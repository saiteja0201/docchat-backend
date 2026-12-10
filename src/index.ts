import { createApp } from "./app";
import { config } from "./config";
import { migrate } from "./db/migrate";
import { failInterruptedJobs } from "./services/ingest";

async function main() {
  await migrate();
  await failInterruptedJobs();
  createApp().listen(config.PORT, () => console.log(`api listening on :${config.PORT}`));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
