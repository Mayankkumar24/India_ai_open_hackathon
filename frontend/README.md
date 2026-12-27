# Twiggy React frontend

React 19, TypeScript, Vite, plain CSS and Lucide icons. The app uses the separate Twiggy backend through its REST routes. Node.js 24 is recommended. This folder can sit beside twiggy-backend.

## Local setup

In a terminal inside twiggy-backend, run npm ci and npm run build once, then npm start. Check http://127.0.0.1:3000/health. Keep this terminal open.

In a second terminal inside twiggy-frontend:

```sh
npm ci
npm run dev
```

Open the Local URL Vite prints, normally http://localhost:5173. Configure Sarvam exclusively in the backend .env. Without a key the server runs limited local rules. Vite forwards /api to http://127.0.0.1:3000. To change that, set TWIGGY_API in the shell before starting Vite. For production, run npm run build, serve dist over HTTPS and route /api to your backend on the same origin. Never put provider secrets in the browser.

## Try the demo

- A fresh tab without credentials creates a guest via POST /api/eval/token, using Bengaluru, vegetarian, ₹500 and **no saved allergies**. Set your preferences before ordering. Saving them resets the cart and search history. If eval registration is disabled, use Sign in or create an account.
- Search for “spicy under ₹300 in 30 minutes no peanuts”. Choose a result and increase the quantity. The backend should reject a total of ₹300 or higher. Under means strictly below. Clear the cart to reset search restrictions.
- Tap a dish to see metadata. Food photographs are generated illustrations for selected categories. Other dishes use a utensils icon. Only the catalogue supplies ingredient flags. Always check preferences and listed allergens. This is a simulated service.
- Use Review order and then Place order. A total above ₹2,000 requires another explicit confirmation. Try setting the profile budget to ₹3,000 and adding six ₹343 dosas from the same restaurant.
- Orders refresh every 2.5 seconds while active. Cancel before preparation starts. The backend controls transitions and final eligibility.
- Session credentials, saved dish IDs and recent search turns use browser session storage. The backend stores profile, cart and orders. Sign in before shopping to use an existing account. Guest data does not merge on sign-in.

## Implementation notes

- src/main.tsx manages screens, local chat state and checkout. src/Components.tsx provides drawers and dish imagery. src/Art.tsx contains the logo and Genie illustration.
- src/Chat.tsx reads SSE responses from POST /api/chat. It displays tool names, timings, result cards, preview receipts and approval controls. The active order uses an authenticated event stream and polling fallback. src/api.ts handles REST and manual search constraints.
- src/Voice.tsx handles Sarvam microphone input and on-demand playback with optional browser fallback. src/Group.tsx implements invitation links, member carts, polling and host approval. The home feed uses GET /api/recommendations. See START-HERE.md for setup and test flows.
- npm test runs five local search regression tests. npm run build runs TypeScript and Vite. npm run preview serves the production output locally.
- Expand the Genie trace to see provider attempts, selected intent and search mode. Explore shows ranked discovery results with a keyword fallback.

## Multi-restaurant checkout

Use the backend bundled with this release. In Explore, add a dish, close the cart, then select another restaurant in the same city. The cart groups deliveries with their individual subtotals and ETAs. One preview authorizes the combined order. Under Orders you can cancel individual deliveries or all remaining eligible deliveries. The UI refreshes via polling. Each cancellation updates the active total but retains the original receipt.
