// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

interface IERC20 {
    function balanceOf(address) external view returns (uint256);
    function approve(address, uint256) external returns (bool);
    function decimals() external view returns (uint8);
}

struct Route { address from; address to; bool stable; address factory; }

interface IAeroRouter {
    function swapExactETHForTokens(uint256 amountOutMin, Route[] calldata routes, address to, uint256 deadline)
        external payable returns (uint256[] memory);
    function swapExactTokensForETH(uint256 amountIn, uint256 amountOutMin, Route[] calldata routes, address to, uint256 deadline)
        external returns (uint256[] memory);
}

contract Sim {
    struct Result {
        bool buyOk; bool sellOk;
        uint256 tokensReceived; uint256 ethReturned;
        uint256 gasBuy; uint256 gasSell;
        uint256 balanceAfterSell;
        string buyErr; string sellErr;
    }

    receive() external payable {}

    function roundTrip(address router, address weth, address token, address factory, bool stable, uint256 ethIn)
        external returns (Result memory r)
    {
        // Guarded: an address with no ERC-20 interface (or no code at all)
        // must yield a clean "not a token" verdict, not revert the whole
        // simulation and destroy the diagnostic.
        uint256 tokensBefore;
        try IERC20(token).balanceOf(address(this)) returns (uint256 b) {
            tokensBefore = b;
        } catch {
            r.buyErr = "no-erc20-balanceof";
            return r;
        }

        Route[] memory buyRoute = new Route[](1);
        buyRoute[0] = Route(weth, token, stable, factory);

        uint256 g = gasleft();
        try IAeroRouter(router).swapExactETHForTokens{value: ethIn}(0, buyRoute, address(this), block.timestamp + 600) {
            r.buyOk = true;
        } catch Error(string memory e) { r.buyErr = e; }
          catch (bytes memory) { r.buyErr = "lowlevel"; }
        r.gasBuy = g - gasleft();
        if (!r.buyOk) return r;

        // Measure the DELTA, not the balance. When this code is injected at a
        // caller's real address that already holds the token, treating the
        // whole balance as "bought" would sell their existing position too and
        // report a wildly profitable round trip for a token that is in fact a
        // honeypot.
        r.tokensReceived = IERC20(token).balanceOf(address(this)) - tokensBefore;
        if (r.tokensReceived == 0) { r.sellErr = "zero-tokens"; return r; }

        try IERC20(token).approve(router, type(uint256).max) {} catch { r.sellErr = "approve-failed"; return r; }

        Route[] memory sellRoute = new Route[](1);
        sellRoute[0] = Route(token, weth, stable, factory);

        uint256 ethBefore = address(this).balance;
        g = gasleft();
        try IAeroRouter(router).swapExactTokensForETH(r.tokensReceived, 0, sellRoute, address(this), block.timestamp + 600) {
            r.sellOk = true;
        } catch Error(string memory e) { r.sellErr = e; }
          catch (bytes memory) { r.sellErr = "lowlevel"; }
        r.gasSell = g - gasleft();
        r.ethReturned = address(this).balance - ethBefore;
                uint256 afterSell = IERC20(token).balanceOf(address(this));
        r.balanceAfterSell = afterSell > tokensBefore ? afterSell - tokensBefore : 0;
    }
}
