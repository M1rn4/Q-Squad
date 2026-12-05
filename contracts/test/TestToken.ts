import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { network } from "hardhat";
import { getAddress, keccak256, parseSignature, toHex } from "viem";

describe("TestToken", async function () {
  const { viem } = await network.create();
  const publicClient = await viem.getPublicClient();
  const [owner, buyer] = await viem.getWalletClients();
  const ownerAddress = getAddress(owner.account.address);
  const buyerAddress = getAddress(buyer.account.address);

  it("Should give the deployer the initial supply", async function () {
    const token = await viem.deployContract("TestToken");

    assert.equal(await token.read.balanceOf([ownerAddress]), 1_000_000_000n);
    assert.equal(await token.read.decimals(), 6);
  });

  it("Should move tokens and emit the Transfer event", async function () {
    const token = await viem.deployContract("TestToken");

    await viem.assertions.emitWithArgs(
      token.write.transfer([buyerAddress, 250_000n]),
      token,
      "Transfer",
      [ownerAddress, buyerAddress, 250_000n],
    );
    assert.equal(await token.read.balanceOf([buyerAddress]), 250_000n);
  });

  it("Should reject a transfer above the balance", async function () {
    const token = await viem.deployContract("TestToken");

    await viem.assertions.revert(
      token.write.transfer([ownerAddress, 1n], { account: buyer.account }),
    );
  });

  it("Should accept a signed transfer authorization only once", async function () {
    const token = await viem.deployContract("TestToken");
    const nonce = keccak256(toHex("order-1"));
    const message = {
      from: ownerAddress,
      to: buyerAddress,
      value: 250_000n,
      validAfter: 0n,
      validBefore: 2n ** 48n,
      nonce,
    };
    const signature = await owner.signTypedData({
      domain: {
        name: "Q-Squad Test Token",
        version: "1",
        chainId: await publicClient.getChainId(),
        verifyingContract: token.address,
      },
      types: {
        TransferWithAuthorization: [
          { name: "from", type: "address" },
          { name: "to", type: "address" },
          { name: "value", type: "uint256" },
          { name: "validAfter", type: "uint256" },
          { name: "validBefore", type: "uint256" },
          { name: "nonce", type: "bytes32" },
        ],
      },
      primaryType: "TransferWithAuthorization",
      message,
    });
    const { r, s, yParity } = parseSignature(signature);
    const args = [
      message.from,
      message.to,
      message.value,
      message.validAfter,
      message.validBefore,
      nonce,
      27 + yParity,
      r,
      s,
    ] as const;

    await token.write.transferWithAuthorization(args, { account: buyer.account });
    assert.equal(await token.read.balanceOf([buyerAddress]), 250_000n);

    await viem.assertions.revert(
      token.write.transferWithAuthorization(args, { account: buyer.account }),
    );
  });
});
