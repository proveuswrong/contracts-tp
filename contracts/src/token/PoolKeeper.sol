// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {BPS} from "../core/PoolTypes.sol";
import {PullPayment} from "../core/PullPayment.sol";
import {CoherenceMath} from "../core/relevance/CoherenceMath.sol";
import {IReleaseDirectory} from "../release/IReleaseDirectory.sol";
import {IUniswapV3Factory, IUniswapV3Pool, IWrappedEther} from "./IUniswapV3.sol";
import {TruthToken} from "./TruthToken.sol";

struct Market {
    IUniswapV3Factory factory;
    IWrappedEther wrappedEther;
}

/// @notice Puts the tokens the faucet creates for it up for sale on Uniswap, in batches anyone can trigger. Each batch
/// is sold from a little above the market price upwards. What a batch
/// puts into the pool stays there: no function takes it out, only the trading fees it earns.
/// @dev Prices are ticks: a token costs 1.0001^tick ether.
contract PoolKeeper {
    uint24 public constant TRADING_FEE = 10_000;
    /// @dev The spacing Uniswap asks for with this fee.
    int24 public constant PRICE_STEP = 200;
    int24 private constant UNISWAP_HIGHEST_TICK = 887_272;
    int24 public constant HIGHEST_TICK = UNISWAP_HIGHEST_TICK / PRICE_STEP * PRICE_STEP;
    /// @notice About 0.00001 ether for a token.
    int24 public constant STARTING_TICK = -115_200;
    /// @notice About 5%.
    int24 public constant MAX_RISE = 488;
    uint32 public constant AVERAGE_SECONDS = 30 minutes;
    uint16 public constant FIRST_OBSERVATIONS = 200;
    uint256 public constant MIN_BATCH = 10e18;
    uint256 public constant MIN_BATCH_BPS = 500;
    uint256 private constant ROUNDING_SHARE = 1e12;
    uint256 private constant PRICE_BITS = 96;
    uint256 private constant PRECISION_BITS = 128;
    /// @dev 2^128 divided by the square root of 1.0001.
    uint256 private constant INVERSE_ROOT_OF_ONE_TICK = 0xfffcb933bd6fad37aa2d162d1a594001;

    address private immutable _launcher;
    IUniswapV3Factory private immutable _factory;
    IWrappedEther public immutable wrappedEther;
    IReleaseDirectory public immutable releases;
    address public immutable fund;

    TruthToken public token;
    IUniswapV3Pool public pool;
    uint256 public placed;
    int24[] public batchTicks;

    event BatchPlaced(uint256 indexed batchId, int24 fromTick, uint256 amount);
    event FeesCollected(uint256 indexed batchId, uint256 etherToFund, uint256 tokensForNextBatch);

    error NotAllowed();
    error TokenMustSortFirst();
    error PriceRising();
    error BatchTooSmall();
    error PaymentRejected();

    constructor(Market memory market, IReleaseDirectory releases_, address fund_) {
        _launcher = msg.sender;
        _factory = market.factory;
        wrappedEther = market.wrappedEther;
        releases = releases_;
        fund = fund_;
    }

    receive() external payable {
        if (msg.sender != address(wrappedEther)) revert NotAllowed();
    }

    /// @notice Opens the pool and places the first batch. Reverts if someone opened this very pool before.
    function open(TruthToken token_) external {
        if (msg.sender != _launcher || address(token) != address(0)) revert NotAllowed();
        if (address(token_) >= address(wrappedEther)) revert TokenMustSortFirst();
        token = token_;
        pool = IUniswapV3Pool(_factory.createPool(address(token_), address(wrappedEther), TRADING_FEE));
        pool.initialize(sqrtPriceAt(STARTING_TICK));
        pool.increaseObservationCardinalityNext(FIRST_OBSERVATIONS);
        _placeAbove(STARTING_TICK);
    }

    /// @notice Places the tokens held here, but for a tiny rest, one step above the highest of the
    /// current, the average and the starting price. Waits while the current price is far above the others or Uniswap
    /// has no average yet. It may be any amount below them, since the batch does not follow it down.
    function placeBatch() external {
        (, int24 current,,,,,) = pool.slot0();
        int24 average = averageTick();
        int24 settled = average > STARTING_TICK ? average : STARTING_TICK;
        if (current > settled + MAX_RISE) revert PriceRising();
        _placeAbove(current > settled ? current : settled);
    }

    /// @notice Sends the trading fees a batch earned in ether to the development fund, together with those of other
    /// batches from the same price. Those in tokens join the next batch. Once the release power has ended nobody can collect.
    function collectFees(uint256 batchId) external {
        if (!releases.powerActive()) revert NotAllowed();
        int24 fromTick = batchTicks[batchId];
        pool.burn(fromTick, HIGHEST_TICK, 0);
        (uint128 tokens, uint128 etherWei) =
            pool.collect(address(this), fromTick, HIGHEST_TICK, type(uint128).max, type(uint128).max);
        emit FeesCollected(batchId, etherWei, tokens);
        wrappedEther.withdraw(etherWei);
        if (!PullPayment.tryPay(fund, etherWei, false)) revert PaymentRejected();
    }

    /// @notice Uniswap asks here for the tokens of a batch.
    function uniswapV3MintCallback(uint256 tokensOwed, uint256, bytes calldata) external {
        if (msg.sender != address(pool)) revert NotAllowed();
        token.transfer(msg.sender, tokensOwed);
    }

    function batchCount() external view returns (uint256) {
        return batchTicks.length;
    }

    /// @notice The average tick of the last `AVERAGE_SECONDS`. Reverts while Uniswap's record is shorter. Anyone
    /// can make room for a longer one with `increaseObservationCardinalityNext`.
    function averageTick() public view returns (int24) {
        uint32[] memory secondsAgos = new uint32[](2);
        secondsAgos[0] = AVERAGE_SECONDS;
        (int56[] memory sums,) = pool.observe(secondsAgos);
        return int24((sums[1] - sums[0]) / int56(uint56(AVERAGE_SECONDS)));
    }

    /// @notice Uniswap's form of a price, the square root of 1.0001^tick times 2^96, approximately. For the ticks
    /// Uniswap allows, up to `UNISWAP_HIGHEST_TICK` on either side of zero.
    function sqrtPriceAt(int24 tick) public pure returns (uint160) {
        uint256 one = 1 << PRECISION_BITS;
        uint256 factor = INVERSE_ROOT_OF_ONE_TICK;
        uint256 inverse = one;
        for (uint256 rest = uint24(tick < 0 ? -tick : tick); rest != 0; rest >>= 1) {
            if (rest & 1 != 0) inverse = inverse * factor >> PRECISION_BITS;
            factor = factor * factor >> PRECISION_BITS;
        }
        uint256 root = tick > 0 ? type(uint256).max / inverse : inverse;
        return uint160(root >> PRECISION_BITS - PRICE_BITS);
    }

    function _placeAbove(int24 tick) private {
        uint256 held = token.balanceOf(address(this));
        uint256 share = placed * MIN_BATCH_BPS / BPS;
        if (held < MIN_BATCH || held < share) revert BatchTooSmall();
        int24 fromTick = _nextStep(tick);
        uint256 amount = held - held / ROUNDING_SHARE;
        uint256 liquidity = CoherenceMath.mulDiv(amount, sqrtPriceAt(fromTick), 1 << PRICE_BITS);
        (uint256 taken,) = pool.mint(address(this), fromTick, HIGHEST_TICK, uint128(liquidity), "");
        placed += taken;
        emit BatchPlaced(batchTicks.length, fromTick, taken);
        batchTicks.push(fromTick);
    }

    function _nextStep(int24 tick) private pure returns (int24) {
        int24 steps = tick / PRICE_STEP;
        bool roundedUp = tick < 0 && tick % PRICE_STEP != 0;
        return (roundedUp ? steps : steps + 1) * PRICE_STEP;
    }
}
