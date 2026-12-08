# bitBeanieBabies devnet test mint

Test-only mint site on Solana **devnet** (no real money).

- Site: https://bitbeaniebabies.com/ (served from `docs/`)
- `scripts/setup.mjs`: creates the Core collection + Core Candy Machine (groups `public` = 0.1 SOL solPayment, `bot` = thirdPartySigner) and loads the 2,010 config lines. Run via the "Setup devnet Candy Machine" workflow.
- `scripts/bot.mjs`: "send to mint" bot. Watches the deposit address, adds up SOL per sender, mints one NFT per full 0.1 SOL to the sender (memo `bbmint:<buyer>` keeps count on-chain). Runs in GitHub Actions every 20 min for ~58 min.
- `lib/ledger.mjs`: shared payment math used by the bot and the live feed on the page.
- `src/app.js` → `npm run build` → `docs/app.js`.
- Secrets: `ADMIN_KEY`, `BOT_KEY` (base58 devnet keypairs).
- $BEANIE payment/burn: placeholder button only, not built yet.

Note: on this test, all images and metadata are public in this repo. For mainnet, host them on Arweave and keep unminted items hidden.
