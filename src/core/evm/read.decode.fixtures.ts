import { invoke } from "../tool"
import { defineEvmRead } from "./read"
import { FakeEvmChain } from "./testing"
import { FakeServices } from "./testing.services"

/** The call context of every `decode` test. */
const CTX = { cwd: process.cwd() }

/** A fake chain and the three fake services behind one `web3_evm_read`, with a `decode` that calls it. */
export function setupDecode(chain = "ethereum") {
  const fake = new FakeEvmChain(chain)
  const services = new FakeServices()
  const tool = defineEvmRead({ fetch: services.fetch(fake.fetch), env: {} })
  const decode = async (args: Record<string, unknown>) =>
    (await invoke(tool, { method: "decode", ...args }, CTX)).decode!
  const refused = (args: Record<string, unknown>) => invoke(tool, { method: "decode", ...args }, CTX)
  return { fake, services, tool, decode, refused }
}
