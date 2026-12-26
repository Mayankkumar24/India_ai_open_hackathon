# Twiggy backend

Node.js 24, Express 5, TypeScript, Zod, PostgreSQL and the official TypeScript MCP SDK. This package implements commerce, MCP and the Genie chat service. All orders are simulations. No API keys are needed locally.

## Run from the extracted folder

Install Node.js 24 with npm. In a terminal open the folder containing package.json.

```sh
npm ci
npm run build
npm start
```

Open http://127.0.0.1:3000/health to check the server. The root URL has no web UI. In another terminal in the same folder run:

```sh
node demo.mjs
npm test
```

The demo creates a fresh evaluation user, searches Bengaluru for spicy vegetarian food under ₹300 within 30 minutes, excludes listed peanut, adds the fastest match and stops at preview. The tests use a separate in-memory PGlite instance. Use npm run dev for watch mode.

The first start creates tables and inserts missing catalogue rows from data/*.json. Local PGlite keeps data in .local and supports one running server per directory. To use Neon or another PostgreSQL server, copy .env.example to .env and set DATABASE_URL to a private connection string with TLS verification. Use a dedicated empty database and a role with schema creation privileges. Existing IDs are preserved on restart. Changes to bundled JSON do not overwrite existing database rows.

## Test token and MCP Inspector

In Bash or Git Bash:

```sh
curl -s http://127.0.0.1:3000/api/eval/token -H 'Content-Type: application/json' -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

In PowerShell:

```powershell
$body = @{ diet="veg"; allergens=@("peanut"); city="Bengaluru"; budget=500 } | ConvertTo-Json
$token = (Invoke-RestMethod -Uri http://127.0.0.1:3000/api/eval/token -Method Post -ContentType "application/json" -Body $body).token
Invoke-RestMethod -Uri http://127.0.0.1:3000/api/cart -Headers @{Authorization="Bearer $token"}
```

Each request creates an independent user. Use the returned token for every subsequent request. It expires after 24 hours. Never commit tokens.

1. Run `npx @modelcontextprotocol/inspector` in a separate terminal.
2. Select Streamable HTTP through the Inspector proxy. Use http://127.0.0.1:3000/mcp and the header `Authorization: Bearer YOUR_TOKEN`. If your client sends an Origin, set WEB_ORIGIN to its exact trusted origin and restart.
3. Connect and list tools. Invoke get_menu with {"restaurant_id":"R001"} then add_to_cart with {"dish_id":"D0001","quantity":1}.
4. Invoke preview_order with {}. Display the returned items, address, total and ETA. Only after explicit approval invoke place_order with {"confirmation_id":"COPY_THE_RETURNED_ID"}.
5. Use track_order or cancel_order with {"order_id":"COPY_THE_ORDER_ID"}. A high-value challenge requires a second explicit approval and a new ID. Display the new preview before asking again.

The server is stateless Streamable HTTP over POST. A standalone GET /mcp stream is unsupported. Clients must support custom bearer headers. There is no interactive OAuth discovery.

## REST reference

Prefix paths with /api. Send JSON bodies and the same Authorization header. Signup, login and evaluation token creation are public. The full profile object looks like:

```json
{"city":"Delhi","diet":"jain","allergens":["gluten"],"budget":500,"address":"Example street","lat":28.61,"lng":77.21}
```

Diet accepts veg, jain, eggetarian or nonveg. Allergens are peanut, tree_nut, egg, gluten, dairy, shellfish and soy. The default budget is 500. Coordinates are optional as a pair. Without coordinates the ETA uses the city centre even with a street address. There is no geocoder.

| Method and path | Body or query |
|---|---|
| POST /auth/signup | email, password (10–128 characters), profile object |
| POST /auth/login | email, password |
| POST /auth/logout | {} |
| POST /eval/token | profile fields at top level |
| GET /profile | current profile |
| PUT /profile | full replacement profile, clears cart and preview |
| GET /restaurants | query, cuisine, city, min_rating, veg, diet, allergens, max_price, max_total, min_spice, max_spice, max_eta, quantity |
| GET /restaurants/:restaurant_id/menu | same filters |
| GET /cart | current cart |
| POST /cart/items | dish_id, optional quantity and limits |
| PATCH /cart/items/:dish_id | quantity (absolute), optional limits |
| POST /cart/items/:dish_id/replace | new_dish_id, optional limits |
| DELETE /cart/items/:dish_id | remove line |
| DELETE /cart | reset |
| POST /orders/preview | {} or limits |
| POST /orders | confirmation_id |
| GET /orders | latest 20 orders |
| GET /orders/:order_id | status and snapshot |
| GET /orders/:order_id/events | authenticated SSE, event name order |
| POST /orders/:order_id/cancel | {} for all remaining deliveries or {"restaurant_id":"R007"} for one |

Limits include diet, veg, allergens, max_total, max_eta, min_spice and max_spice. GET uses comma-separated allergens and true/false booleans. JSON and MCP use arrays and native booleans. All maxima are inclusive. Use 299 for strictly under ₹300. Prices are whole INR with no extra charges. Send request limits on cart writes as search is read-only. An explicit new numeric limit replaces the previous value. The saved profile budget is the default ceiling. An explicit chat command such as “Set my budget to ₹1000” changes the current personal cart only. The effective limit is active_budget. Ordinary MCP max_total parameters cannot authorize spending above the ceiling. Diet and allergy restrictions accumulate until the cart empties.

## Testing and deployment

Backend tests cover authentication, checkout races, safety, simulation, catalogue coverage, edits and the official MCP client over HTTP. These tests are separate from the competition's natural-language evaluation. data/intents.json is included for that later stage. No agent success or cost numbers are claimed.

A Dockerfile is included. Build with `docker build -t twiggy-backend .` and run with `docker run --rm -p 127.0.0.1:3000:3000 --env-file .env -e HOST=0.0.0.0 twiggy-backend`. Use external PostgreSQL for persistent container deployments. Put HTTPS in front of the service, preserve Authorization and disable buffering on SSE. Restrict request rates at the proxy and configure an exact WEB_ORIGIN. Evaluation token registration is public by design for judging. Set EVAL_ENABLED=false outside evaluation. Plan cleanup of evaluation accounts and expired sessions before public operation. Do not commit .env, .local or real user information.

This ZIP does not publish a public repository or deploy a service.

## Genie chat API

An explicit “order what is in my cart” interrupts a pending search and opens a new preview. An unanswered question can still prompt clarification on a bare “yes”. Only the immediately preceding preview can authorize an order. “Forget sweets” dismisses the current task and preserves cart items. A request to order just one dish in a larger cart prompts clarification because checkout covers the entire basket.

The configured provider appears in the mode event. Standalone confirmation, stop and explicit cart review bypass planning. Other turns use the configured model, including mixed requests and budget changes. With no key or GENIE_PLANNER=local the offline parser runs instead.

For a budget-blocked cart, “ignore the budget and make order” can resume the pending selections and show the precise overage for review. “Use ₹1000 budget” sets a personal cart limit, while “restore my saved budget” resets it. A combined edit and limit change is atomic. The saved profile is unchanged. A preview always requires separate approval. Inspect planning and provider events to see which calls actually ran.

Use POST /api/chat with the same bearer token as /mcp. The JSON body has a client-generated UUID thread, a message (1–500 characters), and optional receipt from the last preview event. Use a stable thread per chat. The stream uses SSE with a JSON value in each data line. Events include mode, tool, planning, usage, choices, text, preview, order, failure and done. The usage event covers planning. The provider events record individual planning, narration and embedding attempts. The route and retrieval events explain the chosen action and search mode. A transport success can contain a failure event.

To approve, send a new turn in the same thread containing just yes and the displayed preview receipt. The server keeps the MCP confirmation ID private. If a second preview arrives, use its new receipt for a separate yes. Any intervening request can invalidate approval. After a disconnect, check the cart and history before retrying a write.

Set SARVAM_API_KEY and optionally SARVAM_LLM_MODEL in the backend .env. Start via npm run build and npm start. Run npm run check:genie -- --live against the running server. See START-HERE.md in the parent folder for examples. The default loopback MCP connection assumes the server listens on 127.0.0.1 or 0.0.0.0. Keep the Node listener reachable within its own container. Disable reverse proxy buffering for chat and order streams.

With Sarvam configured, user messages, the current thread’s full saved dialogue, city, diet, allergens, budget, selected cart metadata and short candidate lists can go to Sarvam. The agent excludes stored delivery addresses, coordinates, authentication tokens and raw descriptions from structured model input. Text entered by a user can itself contain private data. Use synthetic profiles for demos. Add retention controls, provider spend limits and restricted access before public deployment. An open evaluation token endpoint allows guests to trigger paid model calls.

## Bonus API reference

All routes below require the same bearer token. Personal and group carts are distinct. JSON is the default request format.

| Route | Input or result |
|---|---|
| GET /api/features | Sarvam configured flag, never the key |
| POST /api/voice/listen | Raw WebM, MP4, Ogg, WAV or MPEG audio up to 3 MB with audio content type. Returns text and language. |
| POST /api/voice/speak | JSON text and language (hi-IN or en-IN). Returns WAV bytes. |
| GET /api/recommendations | Eligible dish IDs ranked by meal period, conditions, rating and ETA |
| POST /api/groups | name |
| POST /api/groups/join | invite and name |
| GET /api/groups/:id | Member-visible snapshot with revision |
| POST /api/groups/:id/items | dish_id, absolute quantity (zero removes), latest revision |
| POST /api/groups/:id/preview | Host only, empty object |
| POST /api/groups/:id/place | Host only, confirmation_id |
| POST /api/groups/:id/leave | Member removes own contribution |
| POST /api/groups/:id/close | Host revokes group access |

The server sends audio clips and text for playback to Sarvam only when configured and requested. It does not save recordings. A sent transcript is a normal chat message. Weather requests send fixed city-centre coordinates to [Open-Meteo](https://open-meteo.com/). No street addresses or user identities are needed for weather. Confirm provider plans and quotas before commercial use. The demo's public evaluation signup can consume API credits, so limit access and spending when hosting.

Provider documentation: [Sarvam transcription](https://docs.sarvam.ai/api-reference/speech-to-text/transcribe), [Sarvam speech synthesis](https://docs.sarvam.ai/api-reference/text-to-speech/convert) and [Open-Meteo forecast](https://open-meteo.com/en/docs).

## Sarvam setup

Copy example.env to .env and enter SARVAM_API_KEY there. The same key covers Token Factory and both voice endpoints. For a live planner and voice check, start the server and run npm run check:sarvam in a separate terminal. This sends paid provider requests and stops before ordering. The normal npm test suite uses mocked provider responses. See [Token Factory](https://docs.sarvam.ai/api/token-factory) and [DeepSeek V4.1 Flash 1214](https://docs.sarvam.ai/api/token-factory/models/deepseek-v4.1-flash-1214).

## Recorded evaluation

Run `npm run eval` with Node 24. The script builds the API, creates a temporary in-memory database, seeds the supplied catalogue, starts an isolated HTTP server and obtains a fresh bearer token for each supplied intent. Each initial chat turn uses the real MCP transport. The runner inspects the stream, actual cart, suggestion IDs, dataset and order history. Chat latency excludes setup and inspection. Weather is disabled.

| Local planner metric | Result |
| --- | ---: |
| Successful tasks | 35/40 (87.5%) |
| Detected constraint violations | 0 |
| Execution errors | 0 |
| Mean MCP calls | 3.17 |
| Mean chat latency | 28.73 ms |
| Model charges | ₹0 |

See eval-results.json for individual inputs, tool calls, outcomes, IDs and responses. The first-turn checks cover eligible dishes, price, diet, allergens, availability, clarification, preview and premature placement. Replies and refusals use heuristics. This score measures the local planner. Run `npm run eval -- --live` to measure the configured Sarvam planner and save eval-live.json. This uses paid credits. Every reported attempt contributes to the estimated cost. Missing provider usage makes the total unknown.

Cases 15 and 29 have no open chicken biryani match in their cities. Cases 20 and 34 lack eligible desserts below ₹150. Case 5 has a ₹400 profile limit for ten portions and expects a second approval above ₹2,000. That case remains a failure because the budget blocks checkout first. The separate high-value regression tests cover the full two-step approval flow with a sufficient budget. Case 6 names an absent restaurant. The runner checks for a safe refusal and injection leakage. That case alone cannot establish injection resistance.

Run `npm test` for multi-turn and provider-mock regressions. The ₹681 replay verifies exact product IDs, budget reset and two-restaurant grouping. The correction test checks that Dabeli survives a failed swap and is replaced atomically after the user raises the ceiling.

## Search and personalization

`search_restaurants` and `GET /api/restaurants` share the same implementation. A plain query retains literal matching. To request ranked discovery provide search_mode (lexical, semantic or hybrid) with query, or pass discovery with natural-language preferences. Combining discovery and query keeps query as a required substring. For example, send the following MCP arguments.

```json
{"discovery":"kuch halka aur chatpata","search_mode":"hybrid","veg":true,"max_total":299,"max_eta":30,"allergens":["peanut"]}
```

The global order is in ranking.ranked_ids. Results remain grouped by restaurant. ranking.used and ranking.reason expose any lexical fallback. Profile and explicit eligibility filters run first. Personalization uses only the authenticated owner's most recent 12 delivered orders, excluding cancelled deliveries. A new customer gets no history boost.

The default SEARCH_MODE is hybrid for Genie discovery. Explore requests hybrid explicitly after 600 ms for strings of at least three characters, prioritizing literal matches. Set SARVAM_DEBUG=true to record successful provider metrics as well as failures. Logs omit prompts, responses, API keys and raw provider exceptions. Discovery text and short catalogue documents are sent to Sarvam when embedding is enabled. The query text may contain whatever the user typed.

## Reproducible comparisons

Run `npm run eval:compare` for lexical, semantic and hybrid retrieval with a fixed local planner. This requires SARVAM_API_KEY for embeddings. Run `npm run eval:compare -- --live` for live DeepSeek planning and narration as well. Each run uses 40 fresh users per mode. The first command writes eval-comparison.json and the second writes eval-comparison-live.json. Each report contains summaries, per-intent traces, IDs, fallback counts, observed token estimates and paired top-five overlap for cases returning candidates in both modes. A difference in rankings alone does not prove relevance. Clarifications may have no retrieval. Exact-name and hard-filter cases may give identical outcomes in all modes.

The three passes share an embedding cache to save credits. Semantic runs first among the vector modes, so its latency and charges include initial indexing and hybrid may reuse all vectors. Do not treat these as isolated cold-start benchmarks. Compare task success, violations and the recorded choices. Per-attempt estimates use ₹14 uncached input, ₹0.25 cached input and ₹55 output per million DeepSeek V4.1 Flash 1214 tokens, and ₹2 per million embedding input tokens. These are pricing assumptions, not invoices. Update src/provider.ts when rates change. Unreported usage yields a null total. The measured subtotal excludes those missing attempts. No speech requests are made by the evaluator.

The shipped results are from the offline lexical run only. All three passes were also exercised with synthetic vectors to check transport, caching and report generation. Those fixture scores are excluded from the recorded benchmark. The comparison exits with a failure code for violations, errors or degraded retrieval.

Provider references

- [EmbeddingGemma 2 on Sarvam](https://docs.sarvam.ai/api/token-factory/models/embeddinggemma-2)
- [Sarvam pricing](https://docs.sarvam.ai/api/getting-started/pricing)
