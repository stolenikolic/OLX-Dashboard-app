import { registerOlxNetGuard } from "@/lib/olx/net-guard";
import { installShutdownHandlers } from "@/lib/workers/shutdown";

registerOlxNetGuard();
installShutdownHandlers();
