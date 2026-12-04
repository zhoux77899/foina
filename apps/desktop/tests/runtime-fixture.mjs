import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import electronPath from "electron";

const require = createRequire(import.meta.url);
const { createRuntimeClient } = require("../out/main/runtime-client.js");
export const runtimeEntry = fileURLToPath(new URL("../out/main/runtime.js", import.meta.url));

export function createRuntimeFixture(directory) {
  const observer = createRuntimeClient({ directory });
  const client = createRuntimeClient({
    directory,
    launch: {
      executable: electronPath,
      entry: runtimeEntry,
      env: { ELECTRON_RUN_AS_NODE: "1" },
    },
  });

  function identify() {
    return observer.connect().catch((error) => {
      if (error.code === "unavailable") return null;
      throw error;
    });
  }

  return {
    directory,
    client,
    observer,
    async stop() {
      const identity = await identify();
      if (!identity) return;

      // Only stop the process authenticated through this test's isolated directory.
      const { pid } = identity;
      try {
        process.kill(pid, "SIGTERM");
      } catch (error) {
        if (error.code === "ESRCH") return;
        throw error;
      }

      const deadline = Date.now() + 5_000;
      while (Date.now() < deadline) {
        if (!(await identify())) return;
        await delay(25);
      }
      throw new Error(`Runtime ${pid} did not exit`);
    },
  };
}
