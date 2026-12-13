import {
  sqliteTable,
  text,
  integer,
  real,
  index,
  uniqueIndex,
  primaryKey,
} from "drizzle-orm/sqlite-core";
import { sql } from "drizzle-orm";

/**
 * Drizzle schema for the CommandSlate feedback and voice API.
 *
 * The tables are deliberately unrelated to each other:
 *
 *  - `feedback`        -> what a person typed and chose to send us. MAY carry
 *                         personal data (they can supply an email so we can
 *                         reply), so it is never public and reads are gated.
 *  - `voiceUsage`      -> per-user, per-day metering for the "Hey Slate" voice
 *                         assistant. Keyed on a VERIFIED user id from the
 *                         identity service (src/lib/identity.ts), because it is
 *                         what we bill and cap on.
 *  - `voiceCreditAccount` / `voiceCreditLedger`
 *                      -> the voice credit balance per user and the audit
 *                         trail of every change to it. Same verified id as
 *                         `voiceUsage`; still no link to the other two.
 *  - `voicePreference` -> the signed-in user's chosen voice id from the
 *                         catalog in src/voice/voices.ts. Same verified id;
 *                         still no join to `feedback`.
 *  - `modPackage` / `modVersion`
 *                      -> the mod marketplace: who owns a mod id, and every
 *                         uploaded version with its review state and, once
 *                         approved, its signed notarisation. Keyed on the
 *                         uploader's verified id; no join to the others.
 *  - `pairedDevice`    -> phones paired to an account for the board link
 *                         (src/link). Same verified id; still no join to
 *                         `feedback`, in either direction.
 *
 * The app records no usage events: `POST /v1/telemetry/events` is a sink that
 * stores nothing (src/telemetry/routes.ts).
 *
 * There is no join between `feedback` and the account-keyed tables and no
 * shared identifier. Do not add one: `voiceUsage` IS a person.
 * `feedback.userId` is client-asserted and unverified; it is not the same thing as `voiceUsage.userId` even when the
 * strings happen to match, and nothing should treat it as such.
 *
 * SQLite mapping: dates -> integer timestamp, booleans -> integer boolean.
 * After editing this file run `npm run db:generate` to emit a new migration.
 */

export const feedback = sqliteTable(
  "feedback",
  {
    /** UUID minted server-side. Never taken from the client. */
    id: text("id").primaryKey(),
    /** Category, validated against FEEDBACK_TYPES in src/feedback/schemas.ts. */
    type: text("type").notNull(),
    /** Optional one-line summary. */
    subject: text("subject"),
    /** The body of the report. Length-capped at the edge. */
    message: text("message").notNull(),
    /**
     * Where the operator has moved this item to. Validated against
     * FEEDBACK_STATUSES; new rows always start at "new".
     */
    status: text("status").notNull().default("new"),
    /**
     * Optional opaque account id from the auth service, when the sender was
     * signed in. Free-form is fine: it is never resolved here.
     */
    userId: text("userId"),
    /** Optional reply-to address the sender chose to give. */
    email: text("email"),
    /** Client build that raised the report, e.g. "1.4.2". */
    appVersion: text("appVersion"),
    /** Validated against PLATFORMS — not arbitrary user-agent text. */
    platform: text("platform"),
    createdAt: integer("createdAt", { mode: "timestamp" }).notNull(),
    updatedAt: integer("updatedAt", { mode: "timestamp" }).notNull(),
  },
  (t) => [
    // The operator's triage view: open items, newest first.
    index("feedback_status_createdAt_idx").on(t.status, t.createdAt),
    index("feedback_createdAt_idx").on(t.createdAt),
    index("feedback_type_idx").on(t.type),
  ],
);

/**
 * A METER, NOT A TRANSCRIPT LOG. This table holds counts, ids and timestamps
 * and nothing else — never prompt text, transcript text, a workspace snapshot,
 * or Grok's reply. The voice bridge carries a user's private workspace through
 * this Worker and the retention story for that content is "we do not keep it";
 * a text column here is the one thing that would make that untrue. Adding a
 * column to this table that could hold free text is a reviewed privacy change,
 * not a schema tweak. See the VOICE PRIVACY RULE in src/env.ts.
 */
export const voiceUsage = sqliteTable(
  "voiceUsage",
  {
    /** UUID minted server-side on the first write of a (userId, period) row. */
    id: text("id").primaryKey(),
    /**
     * The auth service's user id, as returned by a live `GET /me` check — never
     * taken from a request body. 32-char alphanumeric, not a UUID.
     */
    userId: text("userId").notNull(),
    /**
     * UTC day bucket, "YYYY-MM-DD". One row per user per day; the write path
     * upserts into it. Days rather than months so a month's bill is a SUM over
     * rows and a "what did I use this week" question is a range on this column,
     * while the row count stays tiny (one per user per active day).
     */
    period: text("period").notNull(),
    /** How many voice requests landed in this bucket. */
    requests: integer("requests").notNull().default(0),
    /** Tokens sent to the model (text + audio-as-tokens) in this bucket. */
    inputTokens: integer("inputTokens").notNull().default(0),
    /** Tokens the model produced in this bucket. */
    outputTokens: integer("outputTokens").notNull().default(0),
    /**
     * Of `inputTokens`, how many the provider served from its prompt cache.
     * Text brain only (xAI reports `prompt_tokens_details.cached_tokens`).
     * Cached input is billed at a fraction of the uncached rate, so a bill
     * must charge `inputTokens - cachedInputTokens` at full rate and this at
     * the cached rate; billing all input uncached would overcharge.
     */
    cachedInputTokens: integer("cachedInputTokens").notNull().default(0),
    /**
     * Audio time metered in this bucket, in milliseconds: PCM bytes that
     * actually moved, in and out, silence included. Realtime brain only. The
     * app does not stream the microphone up today, so this is currently
     * Grok's OUTBOUND speech alone.
     */
    audioMs: integer("audioMs").notNull().default(0),
    /**
     * Wall-clock time the realtime socket to xAI was OPEN, in milliseconds:
     * from the upgrade being accepted to the socket closing. Realtime brain
     * only. Kept SIDE BY SIDE with `audioMs`, never instead of it: xAI prices
     * speech-to-speech "per minute of audio" and does not say whether a
     * minute is connection time, audio streamed, or audio containing speech.
     * Until a real bill can be compared against both columns, `connectedMs`
     * is the conservative upper bound to bill on; see `billableMs()` in
     * src/voice/metering.ts.
     */
    connectedMs: integer("connectedMs").notNull().default(0),
    /**
     * Text items sent to the realtime model in this bucket — user turns,
     * board-delta notes, tool results, spoken lines — each one a billed
     * "text input" at xAI ($0.004 each as of 2026-09-10). A COUNT, never the
     * text. Kept beside the time meters so a bill can be reconciled against
     * xAI's invoice line by line. See the CREDIT note in src/voice/metering.ts.
     */
    textInputs: integer("textInputs").notNull().default(0),
    /**
     * Characters sent to xAI text-to-speech in this bucket, the pipeline
     * brain's second billed meter (per million characters). A COUNT, never
     * the text. See src/voice/brain-pipeline.ts.
     */
    ttsChars: integer("ttsChars").notNull().default(0),
    /**
     * The brain that wrote this bucket: "realtime", "pipeline" or "text", or
     * "mixed" once two brains wrote the same day (the operator flipped
     * VOICE_BRAIN). Null on rows from before the column. Tells a bill which
     * meters the counters beside it were charged on.
     */
    brain: text("brain"),
    /** First write into this bucket. */
    createdAt: integer("createdAt", { mode: "timestamp" }).notNull(),
    /** Most recent write into this bucket — doubles as "last used" for the user. */
    updatedAt: integer("updatedAt", { mode: "timestamp" }).notNull(),
  },
  (t) => [
    // One index answers both questions that matter. "Usage for this user in
    // this period" is a point lookup on the pair, and it is what the upsert
    // conflicts on — UNIQUE so two concurrent first writes for the same day
    // cannot leave two rows to be summed twice. "Usage for this user over time"
    // is a prefix scan on userId ordered by period; `period` sorts lexically
    // as a date, so the same index serves that ORDER BY without a sort step.
    uniqueIndex("voiceUsage_userId_period_uq").on(t.userId, t.period),
    // Operator-side "who used voice on this day" — a range on period alone.
    index("voiceUsage_period_idx").on(t.period),
  ],
);

/**
 * A user's voice CREDIT BALANCE. One row per user, created by the first
 * grant. The unit is integer MICRO-DOLLARS (millionths of a USD) — see the
 * CREDIT note in src/voice/metering.ts for why money and not minutes, and
 * why micro-dollars and not cents. A call's deduction clamps at zero and the
 * call ends before it gets there; the ONE way below zero is a refund or
 * chargeback landing after the credit was spent, which leaves a debt the
 * next purchase pays off. No call can start while the balance is <= 0.
 *
 * Keyed on the same verified user id as `voiceUsage`, for the same reason:
 * it is what we cap. Still no join to `feedback`.
 */
export const voiceCreditAccount = sqliteTable("voiceCreditAccount", {
  /** The auth service's verified user id. */
  userId: text("userId").primaryKey(),
  /** Current balance in micro-dollars. Integer; negative only after a refund of spent credit. */
  balanceMicros: integer("balanceMicros").notNull().default(0),
  createdAt: integer("createdAt", { mode: "timestamp" }).notNull(),
  updatedAt: integer("updatedAt", { mode: "timestamp" }).notNull(),
});

/**
 * THE AUDIT TRAIL for every change to a balance. A balance that cannot say
 * where it came from is worthless the first time a number looks wrong, so
 * nothing writes `voiceCreditAccount.balanceMicros` without a row here in
 * the same transaction.
 *
 *  - `grant` / `adjust`: an admin moved the balance by hand. `actorUserId`
 *    is the admin's verified id and `reason` is what they typed — the ONLY
 *    free-text column in the voice tables. It is written by an operator with
 *    the admin role, length-capped at the edge, and never holds anything a
 *    user said or their workspace; it is a note like "prototype top-up".
 *  - `usage`: a call spent it. One row PER CALL (id = "usage:" + sessionId),
 *    added to on every flush, so a call's cost is one line and a 30-minute
 *    call is not sixty of them. `actorUserId` and `reason` are null.
 *  - `purchase`: the user bought a credit pack. `packId` names the pack and
 *    `externalPaymentId` the payment; one row per payment, enforced.
 *  - `refund` / `refund_reversed`: the provider took the money back (a
 *    refund or a chargeback) or gave it back again (a chargeback reversed).
 *    `externalPaymentId` is the provider's ADJUSTMENT id — the same unique
 *    index makes a redelivered adjustment a no-op — and `relatedPaymentId`
 *    the payment it adjusts. `reason` holds the provider's action word.
 *
 * `balanceAfterMicros` is the balance the moment the row was last written,
 * so the trail can be read as a statement without replaying it.
 */
export const voiceCreditLedger = sqliteTable(
  "voiceCreditLedger",
  {
    /** UUID for grants/adjustments; "usage:<sessionId>" for a call's spend. */
    id: text("id").primaryKey(),
    userId: text("userId").notNull(),
    /** "grant" | "adjust" | "usage" | "purchase" | "refund" | "refund_reversed". Validated at the edge. */
    kind: text("kind").notNull(),
    /** Signed micro-dollars. Positive puts credit in; usage is negative. */
    deltaMicros: integer("deltaMicros").notNull(),
    /** The account balance after this row's most recent write. */
    balanceAfterMicros: integer("balanceAfterMicros").notNull(),
    /** Verified id of the admin who made a grant/adjust; null for usage. */
    actorUserId: text("actorUserId"),
    /** Admin-typed note, capped at the edge; null for usage. */
    reason: text("reason"),
    /** The call a usage row belongs to; null for grants/adjustments. */
    sessionId: text("sessionId"),
    /**
     * `purchase` rows only: the pack that was bought (src/voice/credit-packs.ts),
     * which payment provider took the money ("paddle", "manual", …)
     * and that provider's id for the payment. A purchase is granted at most
     * ONCE per (provider, payment id) — the unique index below is what makes a
     * replayed webhook a no-op rather than a second grant. Ids only, no text.
     */
    packId: text("packId"),
    provider: text("provider"),
    externalPaymentId: text("externalPaymentId"),
    /** `refund*` rows only: the payment (transaction) the adjustment refers to. */
    relatedPaymentId: text("relatedPaymentId"),
    createdAt: integer("createdAt", { mode: "timestamp" }).notNull(),
    updatedAt: integer("updatedAt", { mode: "timestamp" }).notNull(),
  },
  (t) => [
    // "This user's statement, newest first" is the one read.
    index("voiceCreditLedger_userId_createdAt_idx").on(t.userId, t.createdAt),
    // One grant per (provider, payment id), so two providers cannot collide on
    // an id. NULLs are distinct in SQLite, so the other kinds (which leave
    // both null) are not constrained by this.
    uniqueIndex("voiceCreditLedger_provider_externalPaymentId_uq").on(t.provider, t.externalPaymentId),
  ],
);

/**
 * THE ONE LIVE CALL an account may have. A voice call is a phone call, and
 * an account is one person: two calls at once on the same account is the
 * app's two open workspaces each running its own, both billing the same
 * balance and both talking over the same microphone. The mint refuses a
 * second call while this row says one is live (409 `call_in_progress`), so
 * the app can ask the user to stop the first and then start the other.
 *
 * One row per user, replaced whole on every mint that gets through. It is a
 * CLAIM, not a lock: liveness is decided by the timestamps in
 * src/voice/active-call.ts, so a Durable Object that dies without releasing
 * its row cannot hold the account hostage — the row simply goes stale and the
 * next mint takes it over.
 *
 *  - `mintedAt`     when the ticket was minted; an unopened call is live only
 *                   for the ticket's own lifetime.
 *  - `acceptedAt`   when the socket was accepted; NULL until then.
 *  - `heartbeatAt`  last sign of life from the call's Durable Object (accept,
 *                   reauth, meter flush); an accepted call is live while this
 *                   is recent.
 *
 * Ids and timestamps only, like every voice table. Still no join to
 * `feedback`.
 */
/**
 * THE USER'S CHOSEN VOICE. One row per user, created by the first PUT.
 * `voiceId` is a catalog id from src/voice/voices.ts — the string sent to
 * xAI as `session.update.voice`. Ids only, no transcript. Same verified
 * user id as `voiceUsage`; still no join to `feedback`.
 */
export const voicePreference = sqliteTable("voicePreference", {
  /** The auth service's verified user id. */
  userId: text("userId").primaryKey(),
  /** Catalog id (e.g. "eve", "ara"). Validated against the catalog at the edge. */
  voiceId: text("voiceId").notNull(),
  createdAt: integer("createdAt", { mode: "timestamp" }).notNull(),
  updatedAt: integer("updatedAt", { mode: "timestamp" }).notNull(),
});

export const voiceActiveCall = sqliteTable("voiceActiveCall", {
  /** The auth service's verified user id. */
  userId: text("userId").primaryKey(),
  /** The session id the mint handed the client (the Durable Object's name). */
  sessionId: text("sessionId").notNull(),
  mintedAt: integer("mintedAt", { mode: "timestamp" }).notNull(),
  acceptedAt: integer("acceptedAt", { mode: "timestamp" }),
  heartbeatAt: integer("heartbeatAt", { mode: "timestamp" }).notNull(),
});

/**
 * THE OPERATOR'S AUDIT LOG. One row per call to an /admin route — reads
 * included, so "who looked at this account" is answerable — written in the
 * same request as the action. `actorUserId`/`actorEmail` come from the
 * identity service's answer for the caller's token, never from the body.
 * `payload` is the request as JSON (an admin's reason, an amount, a query),
 * capped at the edge; it never holds anything a user said or their
 * workspace, because no admin route carries those. `idempotencyKey` is the
 * client's key for a write, unique per actor so a retried request finds its
 * first outcome in `result` instead of acting twice.
 */
export const adminAuditLog = sqliteTable(
  "adminAuditLog",
  {
    id: text("id").primaryKey(),
    actorUserId: text("actorUserId").notNull(),
    actorEmail: text("actorEmail").notNull(),
    /** e.g. "user.lookup", "credit.adjust", "refund.record". */
    action: text("action").notNull(),
    /** The account the action was about, when there is one. */
    targetUserId: text("targetUserId"),
    /** A payment or adjustment id the action names, when there is one. */
    targetRef: text("targetRef"),
    idempotencyKey: text("idempotencyKey"),
    payload: text("payload"),
    /** "ok" | "refused" | "error", with `result` as the JSON the route answered. */
    status: text("status").notNull(),
    result: text("result"),
    createdAt: integer("createdAt", { mode: "timestamp" }).notNull(),
  },
  (t) => [
    index("adminAuditLog_createdAt_idx").on(t.createdAt),
    index("adminAuditLog_targetUserId_createdAt_idx").on(t.targetUserId, t.createdAt),
    index("adminAuditLog_actorUserId_createdAt_idx").on(t.actorUserId, t.createdAt),
    uniqueIndex("adminAuditLog_actor_idempotencyKey_uq").on(t.actorUserId, t.idempotencyKey),
  ],
);

/**
 * WHAT THE PAYMENT WEBHOOK SAW. One row per delivery to
 * POST /v1/voice/credit/webhook/:provider, whatever the verdict, so the
 * console can show recent events and the ones that failed. Ids, an event
 * type, a verdict and a reason word — never the body: a Paddle payload
 * carries the buyer's address and Paddle's ids, and the ledger is the
 * record of what moved. `outcome` says what the ledger did with it
 * ("granted", "revoked", "noop", "ignored", "rejected", "error").
 */
export const paymentWebhookEvent = sqliteTable(
  "paymentWebhookEvent",
  {
    id: text("id").primaryKey(),
    provider: text("provider").notNull(),
    eventId: text("eventId"),
    eventType: text("eventType"),
    verdict: text("verdict").notNull(),
    reason: text("reason"),
    outcome: text("outcome").notNull(),
    userId: text("userId"),
    externalPaymentId: text("externalPaymentId"),
    externalAdjustmentId: text("externalAdjustmentId"),
    receivedAt: integer("receivedAt", { mode: "timestamp" }).notNull(),
  },
  (t) => [
    index("paymentWebhookEvent_receivedAt_idx").on(t.receivedAt),
    index("paymentWebhookEvent_outcome_receivedAt_idx").on(t.outcome, t.receivedAt),
    index("paymentWebhookEvent_userId_receivedAt_idx").on(t.userId, t.receivedAt),
  ],
);

/**
 * A PHONE PAIRED TO AN ACCOUNT for the board link (src/link, and
 * commandslate-mobile/docs/board-link-spec.md §3). The ONLY persistent
 * storage the board link adds: the board, chat and every relayed frame live
 * in the link Durable Object's memory and nowhere else.
 *
 * A CREDENTIAL TABLE WITH NO CREDENTIALS IN IT. `tokenHash` is the SHA-256 of
 * the device token; the plaintext is returned once — at pairing and at each
 * rotation — and never stored, so a dump of this table is not a set of
 * working device tokens.
 *
 * `userId` is the auth service's VERIFIED id, the same kind as
 * `voiceUsage.userId` and NOT the client-asserted `feedback.userId`. No join
 * to `feedback` is written, in either direction.
 *
 * NO FREE TEXT. `platform` is an allowlist ("ios" | "android") and `label` a
 * device model identifier held to [A-Za-z0-9 ,._-] and 40 characters at the
 * edge (src/link/pairing.ts), so nothing here can carry board content. A
 * friendly name the operator types stays on the desktop. Adding a free-text
 * column here is a reviewed privacy change, not a schema tweak.
 */
export const pairedDevice = sqliteTable(
  "pairedDevice",
  {
    /** Random id minted server-side. Never taken from the client. */
    id: text("id").primaryKey(),
    /** The auth service's verified user id. */
    userId: text("userId").notNull(),
    /** SHA-256 hex of the CURRENT device token. */
    tokenHash: text("tokenHash").notNull(),
    /**
     * SHA-256 hex of the PREVIOUS token, kept one generation. Presenting it
     * is theft (revoked outright) unless it is a RETRY: the current token has
     * never been used (src/link/pairing.ts classifyDeviceToken). No time
     * limit. Null before the first rotation.
     */
    previousTokenHash: text("previousTokenHash"),
    /** When `previousTokenHash` stopped being current. For diagnosis; no longer a clock on retries. */
    tokenRotatedAt: integer("tokenRotatedAt", { mode: "timestamp" }),
    /**
     * First time the CURRENT token was presented since it was issued. Null
     * means nobody has used it yet, which is what makes a retry with the
     * previous token plausible. Cleared by a normal rotation.
     */
    currentTokenUsedAt: integer("currentTokenUsedAt", { mode: "timestamp" }),
    /**
     * SHA-256 hex of a token a RETRY issued and then replaced before anyone
     * presented it: the sibling of the current token, both minted from
     * `retryParentHash`. It stays good only while it is still that sibling
     * (its parent is still `previousTokenHash`) and the current token is
     * unused; after that, presenting it is theft.
     */
    retryTokenHash: text("retryTokenHash"),
    /** The token `retryTokenHash` was issued from. */
    retryParentHash: text("retryParentHash"),
    /** "ios" | "android". Validated at the edge. */
    platform: text("platform").notNull(),
    /** Device model identifier, allowlisted charset, max 40. */
    label: text("label").notNull(),
    pairedAt: integer("pairedAt", { mode: "timestamp" }).notNull(),
    /** pairedAt + 90 days, absolute. Rotation does not move it. */
    expiresAt: integer("expiresAt", { mode: "timestamp" }).notNull(),
    /** Last successful session mint; "last seen" in the desktop list. */
    lastSeenAt: integer("lastSeenAt", { mode: "timestamp" }),
    /**
     * Set when revoked. The row is KEPT, so a returning token reads as
     * revoked rather than unknown and the operator can see what they revoked.
     */
    revokedAt: integer("revokedAt", { mode: "timestamp" }),
    /**
     * Set when the phone paired END TO END (the redeem said `e2e: "e2e1"`).
     * Null for a phone paired before that, which the cut-over
     * (LINK_E2E_REQUIRED) revokes at its next mint. No key is stored here:
     * the keys live on the two ends only.
     */
    e2ePairedAt: integer("e2ePairedAt", { mode: "timestamp" }),
  },
  (t) => [
    // The mint path: the hot lookup.
    uniqueIndex("pairedDevice_tokenHash_idx").on(t.tokenHash),
    // The theft check runs on every mint whose token is not current.
    index("pairedDevice_previousTokenHash_idx").on(t.previousTokenHash),
    // A retry sibling presented later is found by index too.
    index("pairedDevice_retryTokenHash_idx").on(t.retryTokenHash),
    // The operator's list and the revoke-all sweep.
    index("pairedDevice_userId_idx").on(t.userId),
  ],
);

/** Aggregate schema object handed to Drizzle. */
/**
 * THE MOD MARKETPLACE: one row per mod id, owned by the account that first
 * published it. Nobody else can upload a version under that id. `status`
 * "suspended" blocks new uploads and revokes every version.
 */
export const modPackage = sqliteTable(
  "modPackage",
  {
    id: text("id").primaryKey(),
    ownerUserId: text("ownerUserId").notNull(),
    /** "active" | "suspended". */
    status: text("status").notNull(),
    suspendReason: text("suspendReason"),
    createdAt: integer("createdAt", { mode: "timestamp" }).notNull(),
    updatedAt: integer("updatedAt", { mode: "timestamp" }).notNull(),
  },
  (t) => [index("modPackage_ownerUserId_idx").on(t.ownerUserId)],
);

/**
 * One uploaded version of a mod, through its whole life:
 * "scanning" -> "in_review" -> "published" | "rejected", and later maybe
 * "revoked". The zip lives in R2 (quarantine/ until approved, published/
 * after); `sha256` is taken from the uploaded bytes on arrival and is the hash
 * that gets signed. `statement` and `signature` are only set once published.
 */
export const modVersion = sqliteTable(
  "modVersion",
  {
    id: text("id").primaryKey(),
    modId: text("modId").notNull(),
    version: text("version").notNull(),
    uploaderUserId: text("uploaderUserId").notNull(),
    status: text("status").notNull(),
    sha256: text("sha256").notNull(),
    size: integer("size").notNull(),
    name: text("name").notNull(),
    description: text("description"),
    author: text("author"),
    apiVersion: integer("apiVersion").notNull(),
    /** JSON: ModCapabilities. */
    capabilities: text("capabilities").notNull(),
    /** JSON: path -> sha256 for every file in the zip. */
    files: text("files").notNull(),
    /** JSON: ModFinding[] from the static rules. */
    findings: text("findings").notNull(),
    /** JSON: { engine, result, detail } once the scan has run. */
    scan: text("scan"),
    /** base64 of the signed statement bytes. */
    statement: text("statement"),
    signature: text("signature"),
    keyId: text("keyId"),
    reviewerUserId: text("reviewerUserId"),
    /** Why it was rejected or revoked. Shown to the author. */
    reason: text("reason"),
    createdAt: integer("createdAt", { mode: "timestamp" }).notNull(),
    updatedAt: integer("updatedAt", { mode: "timestamp" }).notNull(),
    publishedAt: integer("publishedAt", { mode: "timestamp" }),
    revokedAt: integer("revokedAt", { mode: "timestamp" }),
  },
  (t) => [
    uniqueIndex("modVersion_modId_version_uq").on(t.modId, t.version),
    index("modVersion_status_createdAt_idx").on(t.status, t.createdAt),
    index("modVersion_uploaderUserId_idx").on(t.uploaderUserId),
  ],
);

/**
 * The operator's edits to the model picker catalog (src/models/catalog.ts),
 * one row per harness. A harness with no row serves the catalog built into
 * the code; a row replaces it whole. `models` and `efforts` are JSON arrays,
 * validated by the admin route before they are written.
 */
export const modelCatalog = sqliteTable("modelCatalog", {
  /** "claude" | "codex" | "grok" | "kimi" | "deepseek". */
  harness: text("harness").primaryKey(),
  models: text("models").notNull(),
  efforts: text("efforts").notNull(),
  updatedAt: integer("updatedAt", { mode: "timestamp" }).notNull(),
  /** The operator's verified account id. */
  updatedBy: text("updatedBy").notNull(),
});

/**
 * A PAID SUBSCRIPTION (`plan` is `basic`, CommandSlate Sync's wire id, or `pro`, the retired plan that still gives it), as Paddle last described it. One row per Paddle
 * subscription (sub_…), written only by the plan webhook and the checkout
 * confirm route, both of which read Paddle's own answer. A user's plan is
 * worked out from these rows at read time (src/plan/plan.ts); nothing else
 * stores "is Sync".
 *
 * The one exception to "Paddle wrote it": an operator's manual grant
 * (POST /admin/users/:userId/plan/grant), id `manual_…`, no customerId, no
 * interval. It lapses at currentPeriodEnd (plan.ts) or when ended by hand.
 *
 * `providerUpdatedAt` is Paddle's `updated_at` for the version of the entity
 * this row holds. Paddle may deliver events out of order, so a write that
 * carries an older one is dropped.
 */
export const planSubscription = sqliteTable(
  "planSubscription",
  {
    /** Paddle's subscription id (sub_…). */
    id: text("id").primaryKey(),
    /** The auth service's verified user id, from the checkout's custom_data. */
    userId: text("userId").notNull(),
    plan: text("plan").notNull(),
    /** Paddle status: active | trialing | past_due | paused | canceled. */
    status: text("status").notNull(),
    /** "month" | "year". */
    billingInterval: text("billingInterval"),
    priceId: text("priceId"),
    customerId: text("customerId"),
    currentPeriodStart: integer("currentPeriodStart", { mode: "timestamp" }),
    currentPeriodEnd: integer("currentPeriodEnd", { mode: "timestamp" }),
    /** When a scheduled cancel takes effect. Null when none is scheduled. */
    cancelAt: integer("cancelAt", { mode: "timestamp" }),
    canceledAt: integer("canceledAt", { mode: "timestamp" }),
    /** When the subscription started, for the monthly voice allowance windows. */
    startedAt: integer("startedAt", { mode: "timestamp" }),
    providerUpdatedAt: integer("providerUpdatedAt", { mode: "timestamp" }).notNull(),
    createdAt: integer("createdAt", { mode: "timestamp" }).notNull(),
    updatedAt: integer("updatedAt", { mode: "timestamp" }).notNull(),
  },
  (t) => [index("planSubscription_userId_idx").on(t.userId)],
);

/**
 * A BASIC TRIAL, one row per account that ever started one. The row is the
 * whole record: the auth service's opaque user id and two times. No email,
 * name, device or address is kept - "has this account tried Basic, and is it
 * still running" is all it answers. The primary key on userId is what makes
 * the trial once per account, even if two starts race.
 */
export const planTrial = sqliteTable("planTrial", {
  /** The auth service's verified user id. */
  userId: text("userId").primaryKey(),
  startedAt: integer("startedAt", { mode: "timestamp" }).notNull(),
  endsAt: integer("endsAt", { mode: "timestamp" }).notNull(),
});

/**
 * PRO'S INCLUDED VOICE, one row per user per monthly window. Spent before
 * bought credit (chargeVoiceCredit). Never rolls over: a new window is a new
 * row, and the old one stays as the record of what was used.
 *
 * `grantedMicros` is fixed when the row is made, at the charged rate of the
 * day, so the allowance means the same money for the whole window.
 */
export const voiceAllowance = sqliteTable(
  "voiceAllowance",
  {
    userId: text("userId").notNull(),
    periodStart: integer("periodStart", { mode: "timestamp" }).notNull(),
    periodEnd: integer("periodEnd", { mode: "timestamp" }).notNull(),
    minutes: integer("minutes").notNull(),
    grantedMicros: integer("grantedMicros").notNull(),
    usedMicros: integer("usedMicros").notNull().default(0),
    createdAt: integer("createdAt", { mode: "timestamp" }).notNull(),
    updatedAt: integer("updatedAt", { mode: "timestamp" }).notNull(),
  },
  (t) => [uniqueIndex("voiceAllowance_userId_periodStart_uq").on(t.userId, t.periodStart)],
);

// ---------------------------------------------------------------------------
// Diagrams: stack blueprints (src/diagrams/) and the stack catalogue
// (src/stack-catalog/). Store methods are in src/db/diagram-store.ts.
// ---------------------------------------------------------------------------

/**
 * THE STACK CATALOGUE, one row per technology (Postgres, Redis, Next.js...).
 * Seeded by migration 0019 from src/stack-catalog/seed.ts, then edited by
 * operators through /admin/stack-catalog. The list fields are JSON, validated
 * by the admin route (src/stack-catalog/catalog.ts) before they are written.
 * Only `published` rows are served to users; `draft` is for entries an agent
 * proposed and staff have not approved yet.
 */
export const stackCatalogEntry = sqliteTable(
  "stackCatalogEntry",
  {
    /** The slug, e.g. "postgres". Stable: diagrams store it as catalogId. */
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    /** JSON: string[], what a user might type ("pg", "postgresql"). */
    aliases: text("aliases").notNull(),
    category: text("category").notNull(),
    /** JSON: { svg?, ref?, license, source } or null. */
    icon: text("icon"),
    /** JSON: CatalogPort[]. */
    ports: text("ports").notNull(),
    dockerImage: text("dockerImage"),
    /** JSON: string[], newest first. */
    versions: text("versions").notNull(),
    /** JSON: { id, name, managed }[]. */
    hosting: text("hosting").notNull(),
    /** JSON: { to, protocol, clients }[]. */
    connections: text("connections").notNull(),
    /** JSON: string[], for a "service" role: the entries that can fill it. */
    implementations: text("implementations").notNull().default("[]"),
    docsUrl: text("docsUrl"),
    /** "published" | "draft". */
    status: text("status").notNull(),
    createdAt: integer("createdAt", { mode: "timestamp" }).notNull(),
    updatedAt: integer("updatedAt", { mode: "timestamp" }).notNull(),
    /** The operator's verified account id, or "seed". */
    updatedBy: text("updatedBy").notNull(),
  },
  (t) => [index("stackCatalogEntry_status_idx").on(t.status)],
);

/** "Request this": a signed-in user asking for a technology the catalogue lacks. */
export const stackCatalogRequest = sqliteTable(
  "stackCatalogRequest",
  {
    id: text("id").primaryKey(),
    userId: text("userId").notNull(),
    name: text("name").notNull(),
    note: text("note"),
    /** "open" | "closed". */
    status: text("status").notNull(),
    /** What the operator did about it, shown back to the requester. */
    resolution: text("resolution"),
    /** The entry that now covers it, when one was added. */
    catalogId: text("catalogId"),
    createdAt: integer("createdAt", { mode: "timestamp" }).notNull(),
    closedAt: integer("closedAt", { mode: "timestamp" }),
    closedBy: text("closedBy"),
  },
  (t) => [
    index("stackCatalogRequest_status_createdAt_idx").on(t.status, t.createdAt),
    index("stackCatalogRequest_userId_idx").on(t.userId),
  ],
);

/**
 * A DIAGRAM (stack blueprint), owned by one account and tagged with the
 * workspace it was made in. `version` goes up by one on every save; the
 * document itself is the rows of the seven content tables below (diagramNode … diagramLine), replaced
 * whole on each save. Deleting sets `deletedAt` and keeps every row.
 */
export const diagram = sqliteTable(
  "diagram",
  {
    id: text("id").primaryKey(),
    userId: text("userId").notNull(),
    workspace: text("workspace").notNull(),
    name: text("name").notNull(),
    /**
     * How it is drawn and edited: "wire" (the stack: catalogue nodes, ports,
     * typed cables) or "brainstorm" (an idea: whiteboard shapes and plain
     * arrows). See DIAGRAM_MODES in src/diagrams/document.ts.
     */
    mode: text("mode").notNull().default("wire"),
    version: integer("version").notNull(),
    /** Size of the document JSON at the last save, for the size cap. */
    bytes: integer("bytes").notNull(),
    createdAt: integer("createdAt", { mode: "timestamp" }).notNull(),
    updatedAt: integer("updatedAt", { mode: "timestamp" }).notNull(),
    deletedAt: integer("deletedAt", { mode: "timestamp" }),
  },
  (t) => [index("diagram_userId_workspace_idx").on(t.userId, t.workspace)],
);

/** A box on a diagram. `parentId` null makes it a root; any node may contain others. */
export const diagramNode = sqliteTable(
  "diagramNode",
  {
    diagramId: text("diagramId").notNull(),
    id: text("id").notNull(),
    parentId: text("parentId"),
    /**
     * "box" | "decision" | "triangle" | "rect" | "ellipse" | "text".
     * Decisions branch with Yes / No ports; rect, ellipse and text are plain
     * whiteboard shapes (a text node is just its name drawn as free text).
     */
    shape: text("shape").notNull().default("box"),
    catalogId: text("catalogId"),
    name: text("name").notNull(),
    versionPin: text("versionPin"),
    hosting: text("hosting"),
    notes: text("notes"),
    /** JSON: { kind, target, label }[]. */
    links: text("links").notNull(),
    /** JSON: the catalogue icon copied in when the node was placed, or null. */
    icon: text("icon"),
    x: real("x").notNull(),
    y: real("y").notNull(),
    width: real("width").notNull(),
    height: real("height").notNull(),
    /** "#RRGGBB" or null (the app's default). */
    color: text("color"),
    /** Array order in the document. */
    ord: integer("ord").notNull(),
  },
  (t) => [primaryKey({ columns: [t.diagramId, t.id] })],
);

/** A named socket on a node's edge. Ids are unique within their node. */
export const diagramPort = sqliteTable(
  "diagramPort",
  {
    diagramId: text("diagramId").notNull(),
    nodeId: text("nodeId").notNull(),
    id: text("id").notNull(),
    name: text("name"),
    /** "left" | "right" | "top" | "bottom". */
    side: text("side").notNull(),
    /** 0..1 along the side. */
    offset: real("offset").notNull(),
    /** "in" | "out" | "both". */
    direction: text("direction").notNull(),
    type: text("type"),
    /** The port number it listens on, e.g. 5432. */
    number: integer("number"),
    ord: integer("ord").notNull(),
  },
  (t) => [primaryKey({ columns: [t.diagramId, t.nodeId, t.id] })],
);

/** A cable from one port to another, and the instruction it carries. */
export const diagramWire = sqliteTable(
  "diagramWire",
  {
    diagramId: text("diagramId").notNull(),
    id: text("id").notNull(),
    fromNodeId: text("fromNodeId").notNull(),
    fromPortId: text("fromPortId").notNull(),
    toNodeId: text("toNodeId").notNull(),
    toPortId: text("toPortId").notNull(),
    protocol: text("protocol").notNull(),
    client: text("client"),
    /** "sync" | "async". */
    mode: text("mode").notNull(),
    auth: text("auth"),
    configKey: text("configKey"),
    note: text("note"),
    color: text("color"),
    /** JSON: string[] of clip ids, in the order the cable passes them. */
    clipIds: text("clipIds").notNull(),
    ord: integer("ord").notNull(),
  },
  (t) => [primaryKey({ columns: [t.diagramId, t.id] })],
);

/** A cable clip on the canvas. Purely visual. */
export const diagramClip = sqliteTable(
  "diagramClip",
  {
    diagramId: text("diagramId").notNull(),
    id: text("id").notNull(),
    x: real("x").notNull(),
    y: real("y").notNull(),
    ord: integer("ord").notNull(),
  },
  (t) => [primaryKey({ columns: [t.diagramId, t.id] })],
);

/** A note on the canvas: free (pinKind null) or pinned to a node or a wire. */
export const diagramNote = sqliteTable(
  "diagramNote",
  {
    diagramId: text("diagramId").notNull(),
    id: text("id").notNull(),
    text: text("text").notNull(),
    /** "node" | "wire" | null. */
    pinKind: text("pinKind"),
    pinId: text("pinId"),
    x: real("x").notNull(),
    y: real("y").notNull(),
    color: text("color"),
    /** "small" | "medium" | "large". */
    size: text("size").notNull().default("medium"),
    author: text("author"),
    ord: integer("ord").notNull(),
  },
  (t) => [primaryKey({ columns: [t.diagramId, t.id] })],
);

/** A freehand pen line on the whiteboard. Purely visual. */
export const diagramStroke = sqliteTable(
  "diagramStroke",
  {
    diagramId: text("diagramId").notNull(),
    id: text("id").notNull(),
    /** JSON: [x, y][], 2 to 4000 pairs. */
    points: text("points").notNull(),
    color: text("color"),
    width: real("width").notNull(),
    ord: integer("ord").notNull(),
  },
  (t) => [primaryKey({ columns: [t.diagramId, t.id] })],
);

/**
 * A drawn line on a brainstorm: a connector from one end to the other, not
 * a cable between sockets. Each end is JSON, either glued to a node's
 * outline ({nodeId, side, offset}, so it follows the node) or a free canvas
 * point ({x, y}). See lineSchema in src/diagrams/document.ts.
 */
export const diagramLine = sqliteTable(
  "diagramLine",
  {
    diagramId: text("diagramId").notNull(),
    id: text("id").notNull(),
    /** JSON: the start end. */
    fromEnd: text("fromEnd").notNull(),
    /** JSON: the finish end. */
    toEnd: text("toEnd").notNull(),
    /** "straight" | "elbow" | "curved". */
    style: text("style").notNull(),
    /** Arrowheads: "none" | "end" | "start" | "both". */
    arrow: text("arrow").notNull(),
    dashed: integer("dashed").notNull(),
    color: text("color"),
    width: real("width").notNull(),
    label: text("label"),
    /** The middle's offset off the straight run; 0 is unbent. */
    bend: real("bend").notNull().default(0),
    ord: integer("ord").notNull(),
  },
  (t) => [primaryKey({ columns: [t.diagramId, t.id] })],
);

/**
 * The last 20 saves of a diagram, each the whole document as JSON (capped
 * well under D1's 2 MB row limit). The primary key is also the save lock:
 * see saveDiagram in src/db/diagram-store.ts.
 */
export const diagramVersion = sqliteTable(
  "diagramVersion",
  {
    diagramId: text("diagramId").notNull(),
    version: integer("version").notNull(),
    name: text("name").notNull(),
    snapshot: text("snapshot").notNull(),
    bytes: integer("bytes").notNull(),
    /** "create" | "save" | "restore". */
    reason: text("reason").notNull(),
    createdAt: integer("createdAt", { mode: "timestamp" }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.diagramId, t.version] })],
);

/** A recorded agent walk through a diagram ("Checkout request"). */
export const diagramWalk = sqliteTable(
  "diagramWalk",
  {
    id: text("id").primaryKey(),
    diagramId: text("diagramId").notNull(),
    userId: text("userId").notNull(),
    name: text("name").notNull(),
    /** The agent's label, e.g. "Claude Code (thread: checkout)". */
    createdBy: text("createdBy").notNull(),
    /** The diagram version the walk was recorded against. */
    diagramVersion: integer("diagramVersion").notNull(),
    createdAt: integer("createdAt", { mode: "timestamp" }).notNull(),
    updatedAt: integer("updatedAt", { mode: "timestamp" }).notNull(),
  },
  (t) => [index("diagramWalk_diagramId_idx").on(t.diagramId)],
);

/** One step of a walk, in order. */
export const diagramWalkStep = sqliteTable(
  "diagramWalkStep",
  {
    walkId: text("walkId").notNull(),
    idx: integer("idx").notNull(),
    nodeId: text("nodeId").notNull(),
    /** What happens at this node. */
    action: text("action").notNull(),
    /** The wire travelled to the next step, or null (last step, or off the blueprint). */
    wireId: text("wireId"),
    offBlueprint: integer("offBlueprint", { mode: "boolean" }).notNull(),
    /** The connection the step needs that is not drawn. */
    offBlueprintNote: text("offBlueprintNote"),
  },
  (t) => [primaryKey({ columns: [t.walkId, t.idx] })],
);

// ---------------------------------------------------------------------------
// Account activity, for the operator console's users list (src/admin/users.ts).
// ---------------------------------------------------------------------------

/**
 * ONE ROW PER ACCOUNT THIS API HAS SEEN, written by the identity resolver
 * each time it verifies a token with the auth service (src/lib/identity.ts,
 * at most once per token per isolate per cache TTL). The auth service owns
 * accounts and does not list them, so this is the only place an operator can
 * see who signs in and when.
 *
 * `email` is the address the auth service returned on the latest
 * verification. It is account data, read only by the operator-gated /admin
 * routes, and is NEVER joined to `feedback`. Rows backfilled by migration 0029
 * from older tables have no email until the account signs in again.
 *
 * `loginCount` and `lastLoginAt` are worked out from `userLogin` on every
 * write rather than incremented, so a retried or concurrent write can never
 * count one sign-in twice.
 */
export const userActivity = sqliteTable(
  "userActivity",
  {
    /** The auth service's verified user id. */
    userId: text("userId").primaryKey(),
    email: text("email"),
    firstSeenAt: integer("firstSeenAt", { mode: "timestamp" }).notNull(),
    /** The latest verified request, to within the identity cache TTL. */
    lastSeenAt: integer("lastSeenAt", { mode: "timestamp" }).notNull(),
    /** Distinct sign-ins: rows in `userLogin` for this account. */
    loginCount: integer("loginCount").notNull().default(0),
    lastLoginAt: integer("lastLoginAt", { mode: "timestamp" }),
  },
  (t) => [index("userActivity_lastSeenAt_idx").on(t.lastSeenAt), index("userActivity_email_idx").on(t.email)],
);

/**
 * ONE ROW PER SIGN-IN. A sign-in is a new token: the auth service issues one
 * per login and its tokens are opaque, so the first time this API verifies a
 * token is when that login is counted. `tokenHash` is the SHA-256 of the
 * token, never the token, the same treatment pairedDevice gives its tokens.
 */
export const userLogin = sqliteTable(
  "userLogin",
  {
    tokenHash: text("tokenHash").primaryKey(),
    userId: text("userId").notNull(),
    /** When this API first verified the token. */
    at: integer("at", { mode: "timestamp" }).notNull(),
  },
  (t) => [index("userLogin_userId_at_idx").on(t.userId, t.at)],
);

/**
 * ENQUIRIES FROM THE WEBSITE'S CONTACT FORM (src/enquiries). A visitor asks
 * about the product, gives feedback, or needs support or billing help, and
 * leaves a name and a reply-to address so we can answer.
 *
 * PERSONAL DATA by construction: name, email, company and free text. Every
 * read is behind the operator bearer token, nothing here is ever logged, and
 * the table is never joined to `feedback` or any account
 * table: an enquirer has no account, and nothing should pretend the email is
 * one. The sender's IP is used only as a rate-limit key and is not stored.
 */
export const contactEnquiry = sqliteTable(
  "contactEnquiry",
  {
    /** UUID minted server-side. Quoted back to the sender as a reference. */
    id: text("id").primaryKey(),
    /** Validated against ENQUIRY_TOPICS in src/enquiries/schemas.ts. */
    topic: text("topic").notNull(),
    name: text("name").notNull(),
    /** Reply-to address. Required: an enquiry we cannot answer is no use. */
    email: text("email").notNull(),
    company: text("company"),
    /** Validated against TEAM_SIZES; kept only on a commercial enquiry (a
     * topic the form no longer offers, so new rows leave it null). */
    teamSize: text("teamSize"),
    message: text("message").notNull(),
    /** Site path the form was sent from, e.g. "/pricing/". Never a full URL. */
    page: text("page"),
    /** "en" or "fr": the language to reply in. */
    locale: text("locale"),
    /** Validated against ENQUIRY_STATUSES; new rows always start at "new". */
    status: text("status").notNull().default("new"),
    createdAt: integer("createdAt", { mode: "timestamp" }).notNull(),
    updatedAt: integer("updatedAt", { mode: "timestamp" }).notNull(),
  },
  (t) => [
    // The operator's inbox: open items, newest first, optionally by topic.
    index("contactEnquiry_status_createdAt_idx").on(t.status, t.createdAt),
    index("contactEnquiry_createdAt_idx").on(t.createdAt),
    index("contactEnquiry_topic_idx").on(t.topic),
  ],
);

export const schema = { feedback, voiceUsage, voiceCreditAccount, voiceCreditLedger, voicePreference, voiceActiveCall, adminAuditLog, paymentWebhookEvent, pairedDevice, modPackage, modVersion, modelCatalog, planSubscription, planTrial, voiceAllowance, stackCatalogEntry, stackCatalogRequest, diagram, diagramNode, diagramPort, diagramWire, diagramClip, diagramNote, diagramStroke, diagramLine, diagramVersion, diagramWalk, diagramWalkStep, userActivity, userLogin, contactEnquiry };
