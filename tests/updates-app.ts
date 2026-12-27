// A stand-in for the installed app, for updates.test.ts: updates.ts only works in a compiled binary with a build.json
// next to it, so the test compiles this into a throwaway Harmonia.app and tells it what to do, one command a line.
import { applyUpdate, checkForUpdates, startUpdates, updateStatus } from "../updates";

startUpdates({ notify: () => {}, busy: () => 0 });
for await (const command of console) {
  const error = command === "apply" ? await applyUpdate() : await checkForUpdates();
  console.log(JSON.stringify({ ...updateStatus(), error }));
}
