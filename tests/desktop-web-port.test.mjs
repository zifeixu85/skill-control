import assert from "node:assert/strict";
import net from "node:net";
import test from "node:test";
import { DEFAULT_WEB_PORT, chooseWebPort, portIsFree } from "../desktop/web-port.mjs";

test("web port: an explicit SKILL_MANAGER_DESKTOP_WEB_PORT wins without probing", async () => {
  let probed = false;
  const port = await chooseWebPort(45000, { isFree: async () => { probed = true; return true; } });
  assert.equal(port, 45000);
  assert.equal(probed, false);
});

test("web port: the fixed default when free, a random port (0) when taken", async () => {
  assert.equal(DEFAULT_WEB_PORT, 43111);
  assert.equal(await chooseWebPort(0, { isFree: async () => true }), DEFAULT_WEB_PORT);
  assert.equal(await chooseWebPort(0, { isFree: async () => false }), 0);
});

test("web port: portIsFree sees a port that is already listening", async () => {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  assert.equal(await portIsFree(port), false);
  await new Promise((resolve) => server.close(resolve));
  assert.equal(await portIsFree(port), true);
});
