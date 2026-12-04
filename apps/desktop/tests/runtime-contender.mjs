import { createRuntimeFixture } from "./runtime-fixture.mjs";

const [directory, workspacePath, title] = process.argv.slice(2);
const { client } = createRuntimeFixture(directory);

process.once("message", async (command) => {
  try {
    if (command !== "start") throw new Error(`Unexpected test command: ${command}`);
    const identity = await client.connect();
    const session = await client.createSession(workspacePath, title);
    process.send({ identity, session, pid: process.pid });
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  } finally {
    process.disconnect();
  }
});

process.send("ready");
