// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {Test} from "forge-std/Test.sol";
import {Assignment, ReleaseTerms} from "../../src/release/IReleaseDirectory.sol";
import {ReleaseDirectory} from "../../src/release/ReleaseDirectory.sol";
import {DevelopmentFund} from "../../src/token/DevelopmentFund.sol";
import {IUniswapV3Factory, IUniswapV3Pool, IWrappedEther} from "../../src/token/IUniswapV3.sol";
import {Market, PoolKeeper} from "../../src/token/PoolKeeper.sol";
import {TokenLaunch, TokenTerms} from "../../src/token/TokenLaunch.sol";
import {TruthToken} from "../../src/token/TruthToken.sol";

interface ITradablePool {
    function swap(address to, bool sellsToken, int256 amount, uint160 sqrtPriceLimitX96, bytes calldata data)
        external
        returns (int256 tokens, int256 etherWei);
}

interface IDepositable {
    function deposit() external payable;
    function transfer(address to, uint256 amount) external returns (bool);
}

contract PoolKeeperPriceTest is Test {
    PoolKeeper internal keeper;

    function setUp() public {
        keeper = new PoolKeeper(
            Market(IUniswapV3Factory(address(0)), IWrappedEther(address(0))), ReleaseDirectory(address(0)), address(0)
        );
    }

    /// Computed with 80 digits outside Solidity.
    function test_PricesMatchUniswapsFormula() public view {
        uint256 tolerance = 1e6;
        assertApproxEqRel(keeper.sqrtPriceAt(-115_000), 252238377470313313167184094, tolerance);
        assertApproxEqRel(keeper.sqrtPriceAt(5_000), 101729702841318637793976746269, tolerance);
        assertEq(keeper.sqrtPriceAt(0), 1 << 96);
    }

    function test_OnlyTheLauncherOpensThePool() public {
        vm.expectRevert(PoolKeeper.NotAllowed.selector);
        vm.prank(makeAddr("stranger"));
        keeper.open(TruthToken(address(1)));
    }
}

/// Runs against Uniswap on Arbitrum Sepolia. Skipped unless ARBITRUM_SEPOLIA_RPC_URL is set.
contract PoolKeeperForkTest is Test {
    string internal constant NAME = "Token";
    string internal constant SYMBOL = "TKN";
    uint160 internal constant LOWEST_PRICE = 4295128740;
    uint160 internal constant HIGHEST_PRICE = 1461446703485210103287273052203988822378723970341;
    address internal owner = makeAddr("owner");
    address internal faucet = makeAddr("faucet");
    address internal tax = makeAddr("tax");
    Market internal market;
    ReleaseDirectory internal releases;
    DevelopmentFund internal fund;
    PoolKeeper internal keeper;
    TruthToken internal token;
    ITradablePool internal pool;

    function setUp() public {
        string memory url = vm.envOr("ARBITRUM_SEPOLIA_RPC_URL", string(""));
        vm.skip(bytes(url).length == 0);
        vm.createSelectFork(url);
        string memory externals = vm.readFile("../fixtures/test-network/externals.json");
        market = Market(
            IUniswapV3Factory(vm.parseJsonAddress(externals, ".uniswapV3Factory")),
            IWrappedEther(vm.parseJsonAddress(externals, ".wrappedEther"))
        );
        releases =
            new ReleaseDirectory(ReleaseTerms(owner, owner, 2 days, block.timestamp + 540 days), new Assignment[](0));
        fund = new DevelopmentFund(owner);
        TokenLaunch launch = launchWith(firstSalt(true));
        keeper = launch.keeper();
        token = launch.token();
        pool = ITradablePool(address(keeper.pool()));
        uint256 etherToTrade = 100 ether;
        vm.deal(address(this), etherToTrade);
        IDepositable(address(market.wrappedEther)).deposit{value: etherToTrade}();
    }

    function launchWith(bytes32 salt) internal returns (TokenLaunch) {
        return new TokenLaunch(TokenTerms(NAME, SYMBOL, faucet, tax, salt), market, releases, address(fund));
    }

    function nextLaunchesTokenAddress(bytes32 salt) internal view returns (address) {
        address launchAt = vm.computeCreateAddress(address(this), vm.getNonce(address(this)));
        uint256 firstNonceOfAContract = 1;
        address keeperAt = vm.computeCreateAddress(launchAt, firstNonceOfAContract);
        bytes memory code =
            abi.encodePacked(type(TruthToken).creationCode, abi.encode(NAME, SYMBOL, faucet, tax, keeperAt));
        return vm.computeCreate2Address(salt, keccak256(code), launchAt);
    }

    function firstSalt(bool sortsFirst) internal view returns (bytes32 salt) {
        while (nextLaunchesTokenAddress(salt) < address(market.wrappedEther) != sortsFirst) {
            salt = bytes32(uint256(salt) + 1);
        }
    }

    function uniswapV3SwapCallback(int256 tokens, int256 etherWei, bytes calldata) external {
        if (tokens > 0) token.transfer(msg.sender, uint256(tokens));
        if (etherWei > 0) IDepositable(address(market.wrappedEther)).transfer(msg.sender, uint256(etherWei));
    }

    function buy(uint256 tokens) internal returns (uint256 etherWei) {
        (, int256 paid) = pool.swap(address(this), false, -int256(tokens), HIGHEST_PRICE - 1, "");
        return uint256(paid);
    }

    function sell(uint256 tokens) internal {
        pool.swap(address(this), true, int256(tokens), LOWEST_PRICE, "");
    }

    function claims(uint256 count) internal {
        vm.startPrank(faucet);
        for (uint256 i; i < count; ++i) {
            token.createForClaim(faucet);
        }
        vm.stopPrank();
    }

    function currentTick() internal view returns (int24 tick) {
        (, tick,,,,,) = keeper.pool().slot0();
    }

    function test_TheLaunchOffersTenTokensJustAboveTheStartingPrice() public {
        assertEq(keeper.batchTicks(0), -115_000);
        assertApproxEqRel(token.balanceOf(address(pool)), 10e18, 1e7);
        assertEq(keeper.placed(), token.balanceOf(address(pool)));
        uint256 paid = buy(1e18);
        assertApproxEqRel(paid, 0.0000114 ether, 0.02e18);
        assertEq(token.balanceOf(address(this)), 1e18);
    }

    function test_APoolOpenedByAStrangerNeedsAnotherTokenAddress() public {
        bytes32 taken = firstSalt(true);
        address expected = nextLaunchesTokenAddress(taken);
        uint24 tradingFee = keeper.TRADING_FEE();
        vm.prank(makeAddr("stranger"));
        market.factory.createPool(expected, address(market.wrappedEther), tradingFee);
        vm.expectRevert();
        launchWith(taken);
        assertTrue(address(launchWith(firstSalt(true)).token()) != address(0));
    }

    function test_ATokenThatSortsAfterWrappedEtherIsRefused() public {
        bytes32 salt = firstSalt(false);
        vm.expectRevert(PoolKeeper.TokenMustSortFirst.selector);
        launchWith(salt);
    }

    function test_ABatchNeedsTenTokensAndAnAverage() public {
        claims(199);
        vm.expectRevert(bytes("OLD"));
        keeper.placeBatch();
        skip(keeper.AVERAGE_SECONDS());
        vm.expectRevert(PoolKeeper.BatchTooSmall.selector);
        keeper.placeBatch();
        claims(1);
        keeper.placeBatch();
        assertEq(keeper.batchCount(), 2);
        assertEq(keeper.batchTicks(1), -115_000);
        assertApproxEqRel(token.balanceOf(address(pool)), 20e18, 1e7);
    }

    function test_ALargePoolNeedsLargerBatches() public {
        claims(3_100);
        skip(keeper.AVERAGE_SECONDS());
        keeper.placeBatch();
        assertApproxEqRel(keeper.placed(), 310e18, 1e7);
        claims(150);
        vm.expectRevert(PoolKeeper.BatchTooSmall.selector);
        keeper.placeBatch();
        claims(10);
        keeper.placeBatch();
    }

    function test_ABatchWaitsWhileThePriceRisesAndThenFollowsIt() public {
        claims(200);
        skip(keeper.AVERAGE_SECONDS());
        buy(5e18);
        int24 risen = currentTick();
        assertGt(risen, keeper.STARTING_TICK() + keeper.MAX_RISE());
        vm.expectRevert(PoolKeeper.PriceRising.selector);
        keeper.placeBatch();
        skip(keeper.AVERAGE_SECONDS());
        keeper.placeBatch();
        int24 from = keeper.batchTicks(1);
        assertGt(from, risen);
        assertLe(from, risen + keeper.PRICE_STEP());
    }

    function test_ASuddenFallDoesNotMakeABatchCheap() public {
        claims(200);
        buy(5e18);
        int24 settled = currentTick();
        skip(1 hours);
        sell(5e18);
        assertLt(currentTick(), settled);
        keeper.placeBatch();
        assertGt(keeper.batchTicks(1), settled);
    }

    function test_FeesInEtherReachTheFundAndFeesInTokensTheNextBatch() public {
        uint256 held = token.balanceOf(address(keeper));
        uint256 paid = buy(5e18);
        sell(1e18);
        uint256 inPool = market.wrappedEther.balanceOf(address(pool));
        keeper.collectFees(0);
        assertApproxEqRel(address(fund).balance, paid / 100, 0.001e18);
        assertEq(market.wrappedEther.balanceOf(address(pool)), inPool - address(fund).balance);
        assertApproxEqRel(token.balanceOf(address(keeper)) - held, 0.01e18, 0.001e18);
        vm.expectRevert();
        keeper.collectFees(1);
        claims(200);
        skip(keeper.AVERAGE_SECONDS());
        uint256 before = keeper.placed();
        keeper.placeBatch();
        assertApproxEqRel(keeper.placed() - before, 10.01e18, 1e14);
        vm.prank(owner);
        releases.endPower();
        vm.expectRevert(PoolKeeper.NotAllowed.selector);
        keeper.collectFees(0);
    }

    function test_NobodyElseCanUseTheKeepersTokensOrSendItEther() public {
        claims(200);
        vm.expectRevert(PoolKeeper.NotAllowed.selector);
        keeper.uniswapV3MintCallback(1, 0, "");
        vm.expectRevert(PoolKeeper.NotAllowed.selector);
        keeper.open(token);
        vm.deal(address(this), 1);
        (bool sent,) = address(keeper).call{value: 1}("");
        assertFalse(sent);
    }
}
