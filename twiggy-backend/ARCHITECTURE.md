# Twiggy backend architecture

## Request boundary

src/app.ts authenticates bearer headers and registers REST routes and the 15 MCP tools defined in src/commerce.ts. Both transports call execute with the authenticated owner. No tool accepts a caller-selected owner. src/auth.ts uses salted scrypt password hashes and stores SHA-256 digests of random 32-byte session tokens. Logout revokes one token.

## Catalogue and constraints

schema.sql separates indexed restaurant and dish identities from the supplied JSON attributes. src/catalog.ts reads one city, computes great-circle travel at 20 km/h rounded up to whole minutes and adds prep time. Each restaurant prepares dishes in parallel. Its ETA is the maximum line ETA and the combined ETA is the maximum group ETA. is_open is authoritative for the simulator. The catalogue has 430 dishes at zero spice despite the dataset guide. The supported range is 0–5.

Zod output schemas omit descriptions and unrelated metadata from both transports. Treat even remaining names as untrusted display text. Filter against stated dish metadata only. The dataset cannot establish cross-contact risk or guarantee food safety. Profile restrictions apply at every write and checkout independently of discovery filters.

## Transaction boundaries

src/db.ts uses parameterized SQL via pg or embedded PGlite. A user row lock serializes mutations. A single JSON cart belongs to that row. A cart edit increments its revision and invalidates its preview. A profile replacement clears both. Catalogue rows are read with shared locks at checkout. One five-minute preview per owner captures the revision, current prices, address, ETA and items.

Placement verifies ownership, expiry and snapshot equality. Above ₹2,000 the first attempt rotates the confirmation ID and creates no order. After final approval the transaction inserts an immutable order snapshot, empties the cart and consumes the preview. Failed or duplicate attempts cannot create another order with the same ID. A confirmation ID establishes preview continuity. The calling assistant is responsible for actually waiting for a human response between calls.

## Simulation

src/server.ts runs a two-second timer. Status derives from persisted creation time and catches up after restart. Order reads also refresh status. For the slowest delivery, transitions occur at 10, 25, 60 and 120 seconds for ACCEPTED, PREPARING, OUT_FOR_DELIVERY and DELIVERED. Only PLACED and ACCEPTED can be cancelled. The SSE endpoint emits changes until a terminal state. The simulated clock is accelerated independently of the displayed delivery estimate.

## Multiple restaurants

Each order has an immutable cart snapshot with groups and an order-local delivery_statuses JSONB map. The combination of order_id and restaurant_id uniquely identifies each delivery. A missing status on a newly placed or legacy single-restaurant order inherits the parent status. The first transition writes all group statuses together. User-scoped order reads lock the parent before advancing or cancelling deliveries. The timer skips locked rows. src/deliveries.ts derives each delivery's time scale as max(0.5, group ETA / checkout ETA). Equal ETAs can progress together. The parent follows the least advanced non-cancelled delivery, or CANCELLED if none remain. SSE compares the entire suborders array, including transitions where the parent status stays the same.

Original cart totals never change. active_total and active_eta_minutes exclude cancelled deliveries and include completed ones. ETA refers to the original estimate, not a countdown. Whole cancellation is atomic across remaining groups. If any has started preparing or progressed further, select a still-eligible restaurant individually. This is simulated commerce and no payments are processed.

## Genie

The orchestrator in `src/genie/agent.ts` runs one turn at a time per user in a single process.

1. `session.ts` loads owner-scoped history and consumes any prior review receipt. Task resets retain the conversation and cart revision. The commerce backend owns cart contents.
2. `controls.ts` recognizes standalone approval, abandonment and explicit checkout before planning. Approval requires the receipt from the preceding review or second approval. An explicit checkout clears stale clarification and obtains a new preview. Only the approval branch can invoke place_order.
3. With Sarvam configured, the planner receives the original transcript, thread history, current cart, saved and active budgets, suggestions and pending plan. It interprets English, Hindi and Hinglish and returns English JSON arguments. The rule-based planner runs only in local mode.
4. `decision.ts` validates the proposal against the cart and current request. It can reject a contradictory write. It leaves language interpretation and the selection of actions to DeepSeek. `batch.ts` resolves menu candidates. `fulfillment.ts` handles discovery, broad recommendations and order history. The legacy router and policy layer serve the offline path.

The Hyderabad regression exposed an unanswered dessert question that could block a later cart review. The regression test asserts the MCP sequence, the unchanged ₹341 cart, receipt rotation and rejection of a stale approval. The Delhi replay verifies that the reference “इसको” still resolves after a mixed add and browse request.

React sends messages to src/genie/http.ts. The provider planner in src/genie/planner.ts uses Sarvam Token Factory via src/sarvam.ts to propose one structured plan_food call. Zod checks its shape. src/genie/agent.ts controls the actual sequence of MCP calls. It never accepts an arbitrary MCP tool name from the model. The server uses the authenticated user's bearer token with the loopback Streamable HTTP endpoint. No database transaction is kept open while waiting for DeepSeek or an MCP call.

A search can make a second DeepSeek request to stream a short comparison of real options. Model prose remains advisory. The app renders the exact prices, ETAs and order status from commerce data. Cart edits trigger preview automatically. An atomic add_to_cart accepts up to three additional lines. Named menu matches retain rating and ETA tie-breaking. Broad discovery uses ranked candidates and meal context. This does not optimize combinations globally. If a selected combination exceeds the cap, the entire write fails. The usual is the last delivered order with cancelled lines excluded.

genie_threads persists the full retained thread, selection IDs, search constraints and pending approval by owner and thread. A browser receipt is separate from the MCP confirmation. A short explicit approval must echo that receipt on a subsequent turn. Approval requests bypass DeepSeek entirely. Any cart edit invalidates the commerce preview. The per-user in-flight guard is process-local. Run one backend process until distributed chat locking is added. Checkout remains protected by the commerce transaction.

No key selects the limited local planner. Automated validation used the Token Factory adapter against a local HTTP mock for structured calls and streamed output, plus actual HTTP MCP requests. This does not establish live provider availability or production language quality.

## Group checkout and context

The invitation UUID travels in the URL fragment. It authorizes joining with an authenticated account and is distinct from user tokens. Group reads require membership. Only the host sees the share token. Members see contributions and display names, never each other's stored profiles. Server-side row locks serialize writes and revision checks reject stale edits. The group snapshot includes group_id to prevent approval crossing into the personal checkout. The shared checkout transaction consumes the confirmation and creates an order under the host account. The group is marked placed within that transaction. Members poll every 2.2 seconds while the panel is open. Closing or expiry blocks access. Expiry does not delete database rows. Configure retention before deployment.

The deterministic ranker applies to eligible home-feed and Genie discovery results. It adds 0.65 for meal matches and 0.9 for suitable weather matches to dish rating, breaking ties on ETA. Menu photography is preferred for secondary home cards. The meal windows use Asia/Kolkata, starting at 05:00, 11:00, 16:00, 19:00 and 23:00. Temperatures of at least 32°C boost cooling dishes. Rain or temperatures at most 18°C boost hot food. Explicit dish ordering keeps the normal ranking unless the message requests contextual recommendations. The additional weights never change an eligibility rule.

## Sarvam transport

The backend calls POST https://api.sarvam.ai/v2/chat/completions with api-subscription-key. DeepSeek V4.1 Flash 1214 uses low reasoning effort for planning. Only one plan_food tool is exposed with required tool choice. Missing, truncated, malformed and multiple tool requests are rejected before executing mutations. Streaming recommendations use reasoning_effort none. Only delta.content is forwarded to the UI. Provider telemetry covers planning, embeddings and streamed narration when usage is available. Reported reasoning tokens are a subset of output tokens.

Saaras v4 uses automatic language detection in codemix mode. Bulbul v4 Flash requests simran_en_customer for English and aparna_hi_customer for Hindi, with configurable overrides and 24 kHz WAV output. Browser voice recordings are sent to the server only after starting a recording. Transcription always fills an editable draft. A new deliberate send is required to approve checkout.

## Dialogue and cart consistency

Genie stores the displayed IDs and dish metadata, the current clarification and a correction target per owner and thread. Catalogue phrases, common spelling variants and a quoted price constrain model plans. The selected IDs must still appear in current safe search results. A failed or ambiguous match can trigger a clarification or alternative cards. It cannot authorize checkout. After mutations Genie checks IDs, quantities, revision and the preview against the returned basket.

An explicit budget_change can set a cart limit, reset it to the saved amount, or allow the quoted total for this order. An exception raises the ceiling only to the amount needed. Changes apply to the shared personal cart until checkout, cart clearing or removal of the last item. They never update the profile. Standalone changes invalidate previous approvals. A limit change combined with edits goes directly through the internal commerce transaction, with a revision check and total recheck. External MCP and REST callers cannot supply the internal override.

A swap preserves the original quantity and can include additional lines in the same database transaction. The commerce layer checks all lines against diet, allergies, restaurant availability and spend limits. Spice is a selection preference and need not apply to dessert. The chat receipt and MCP confirmation remain separate.

## Spoken amounts and item references

The provider interprets spoken amounts and associates unit prices, exact arrival times and deadlines with individual items. The offline parser supports a narrower set of phrases. A blocked provider plan stays in the current thread, bound to the observed cart revision. A resume rechecks menu rows and never inherits previous permission to exceed a limit.

The catalogue supplies branch aliases and product identities. A named restaurant or exact price filters candidates before previous suggestions are applied. A generic dessert request uses the amount left after the main. When the customer explicitly asks for an additional sweet under a price, its price limit is separate from the effective cart ceiling. Existing matching lines count towards a request for both dishes unless the customer requests extra portions. A new preview still requires approval.

## Decision boundaries

The agent validates JSON and rejects unauthorized tools, conflicting edits and invalid quantities. Narrow checks for negation, dish mismatch and spending evidence can ask for clarification. The model cannot place an order. A pending draft contains no approval receipt or budget exception.

A provider call has a bounded timeout. Transient network failures, short rate limits, selected HTTP errors, incomplete JSON, truncation and schema failures can retry once. The second planner attempt allows 4096 output tokens. There is no automatic retry of commerce actions or streamed narration. A failed embedding request falls back visibly to BM25. A failed configured planner returns a safe error.

## Ranking

The search transaction loads eligible dishes and a small history snapshot, then releases the database connection before any embedding request. BM25 uses k1=1.2 and b=0.75 over eligible dishes. EmbeddingGemma 2 uses separate search-query and document prefixes, 768 dimensions and normalized dot products. Catalogue documents are built from dish names, cuisine, diet, spice and a few deterministic discovery tags. These tags are search hints and do not establish health or nutritional properties. Restaurant descriptions, order history and user IDs are excluded from embedding documents.

For 3000 dishes across six cities a linear scan over eligible vectors avoids a database extension. Batches are limited to 64 strings. Identical document text shares one database vector keyed by model and content. Changes create new fingerprints. Obsolete cache rows may be pruned periodically. Query vectors are cached in process for five minutes with a 256-entry limit. Larger catalogues should benchmark approximate indexes and precomputation before changing storage.

Hybrid uses equal reciprocal-rank fusion with a rank constant of 60 and shared ranks for ties. The combined score gives 80% to relevance and 20% to business ranking. Within the latter, ratings contribute 40%, ETA 25%, price headroom 15% and recency-weighted prior purchases 20%. Exact text matches get a priority boost. These weights are initial assumptions. No ranking step bypasses eligibility or checkout checks.

## Compound requests and history

For each planner call, the server passes the retained user and assistant text for this owner and thread, the current message and the authoritative cart. The same thread context accompanies model-generated recommendations. Tool confirmations, approval receipts, profile address fields and auth headers are excluded from structured history. The text users type can contain personal information. Sending full dialogue increases input tokens and cost. If serialized history exceeds 180,000 characters, the planner asks for a new chat. An older installation cannot recover turns that were already discarded.

Mixed Hindi and English aliases are normalized before catalogue matching. Supported compound requests bind each item to its own operation, price and branch. Genie resolves explicit items against eligible menus before an atomic cart addition. It leaves options out of the order and requires a fresh preview before placement. A reference to an already selected line leaves its quantity unchanged unless the user asks for more. Ambiguity requires clarification. The sweets follow-up remembers returned IDs, skips them when asked for other choices and retains the ETA. Ratings are available, popularity counts are absent.

## Multi-action cart edits

The Sarvam planner accepts mixed-language transcripts and returns a single plan_food call. For a batch it supplies 2–8 ordered actions in English JSON. Each remove or quantity targets an existing cart line. A quantity sets the absolute count. An add increments by its quantity. A swap preserves the old count. New dishes use a query with optional restaurant and unit price. Other constraints apply to the batch. The backend rejects extra prose, invalid schemas, non-Latin scripts and common untranslated commands. The language check is heuristic. The separate narration stream can still use Hinglish.

An unresolved selection can return cards for clarification. A subsequent plan can use option_id only from the current suggestions. The cart transaction locks the user row, validates dish prices, ETAs, diet, allergies and availability, and invalidates old previews. Only a later explicit confirmation can spend the current receipt. The read-only quote_only search can return dishes above the existing cap so that Genie can calculate an exact total before asking about an exception.

## Selection and clarification

A new named add starts a fresh selection. The planner can request continue_pending to update a matching line in a pending list, or resume to retry it. The resolver checks each line before responding, remembers matched selections by dish name within the current revision, and rechecks prices, ratings, arrival times and restrictions. An unresolved line blocks the whole cart write. The response lists conflicts and ambiguous dishes together.

For explicit requests to choose on the user's behalf, choose_for_me picks the lowest price among eligible matches, breaking ties by higher rating, shorter ETA and ID. A numbered choice or exact requested attributes take precedence. Order approval always requires a fresh receipt. SARVAM_DEBUG=true logs the validated action and the presence of selection fields without raw transcripts, IDs, tokens or prices.
