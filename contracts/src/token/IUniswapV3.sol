// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

/// @notice What the token needs of https://docs.uniswap.org/contracts/v3/reference/core/UniswapV3Factory.
interface IUniswapV3Factory {
    function createPool(address tokenA, address tokenB, uint24 fee) external returns (address pool);
}

/// @notice What the token needs of https://docs.uniswap.org/contracts/v3/reference/core/UniswapV3Pool.
interface IUniswapV3Pool {
    function initialize(uint160 sqrtPriceX96) external;
    function increaseObservationCardinalityNext(uint16 observations) external;
    function slot0()
        external
        view
        returns (
            uint160 sqrtPriceX96,
            int24 tick,
            uint16 observationIndex,
            uint16 observations,
            uint16 observationsNext,
            uint8 feeProtocol,
            bool unlocked
        );
    function observe(uint32[] calldata secondsAgos)
        external
        view
        returns (int56[] memory tickCumulatives, uint160[] memory secondsPerLiquidityCumulativeX128s);
    function mint(address owner, int24 tickLower, int24 tickUpper, uint128 liquidity, bytes calldata data)
        external
        returns (uint256 amount0, uint256 amount1);
    function burn(int24 tickLower, int24 tickUpper, uint128 liquidity)
        external
        returns (uint256 amount0, uint256 amount1);
    function collect(address to, int24 tickLower, int24 tickUpper, uint128 max0, uint128 max1)
        external
        returns (uint128 amount0, uint128 amount1);
}

/// @notice Ether as a token, https://docs.arbitrum.io/build-decentralized-apps/reference/contract-addresses.
interface IWrappedEther {
    function balanceOf(address account) external view returns (uint256);
    function withdraw(uint256 amount) external;
}
