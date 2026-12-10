import { ingest, IngestJob } from "../services/documents/ingestService";

// Simple in-process queue so a burst of uploads can't exhaust memory or API rate limits.
const CONCURRENCY = 2;
let running = 0;
const queue: IngestJob[] = [];

export function enqueueIngest(job: IngestJob) {
  queue.push(job);
  pump();
}

function pump() {
  while (running < CONCURRENCY && queue.length) {
    const job = queue.shift()!;
    running++;
    ingest(job)
      .catch((err) => console.error("ingest crashed", err))
      .finally(() => {
        running--;
        pump();
      });
  }
}
