import { createRpcClient } from "./rpc";

/** The one connection to the back-end host. */
export const rpc = createRpcClient();
