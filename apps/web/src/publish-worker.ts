import { publishHandler } from "./publish-handler";
await publishHandler({ publishRunId: process.argv[2], maintenance: !process.argv[2] });
