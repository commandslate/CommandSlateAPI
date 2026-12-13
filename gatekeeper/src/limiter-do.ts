import { DurableObject } from "cloudflare:workers";
import { takeDownload, type LimiterState, type TakeRequest, type TakeResult } from "./limiter";

/**
 * One instance per account (idFromName("account:<id>")). Holds that account's
 * download count for the current UTC day; see src/limiter.ts for the rules.
 * A Durable Object handles one call at a time, so the read-modify-write below
 * cannot interleave with another request for the same account.
 */
export class DownloadLimiter extends DurableObject {
  async take(req: TakeRequest): Promise<TakeResult> {
    const prev = await this.ctx.storage.get<LimiterState>("state");
    const { next, result } = takeDownload(prev, req);
    await this.ctx.storage.put("state", next);
    return result;
  }
}
