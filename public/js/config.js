/**
 * Runtime configuration.
 *
 * When the game is served by its own Node server (Render, Railway, Fly...),
 * leave SERVER_URL empty — it connects to the same origin automatically.
 *
 * When uploading ONLY the /public folder to itch.io (HTML5 zip), set this to
 * your deployed backend, e.g. "https://defuse-saboteur.onrender.com"
 * and set CORS_ORIGIN on the server to allow itch.io (or leave it as *).
 *
 * SHARE_URL (optional): the public page players should open from an invite,
 * e.g. your itch.io page "https://yourname.itch.io/defuse-saboteur".
 */
window.SERVER_URL = window.SERVER_URL || '';
window.SHARE_URL = window.SHARE_URL || '';
// PROMO_URL: page linked from shared results ("We defused it in 12s"). Points at the itch.io page to grow its ranking.
window.PROMO_URL = window.PROMO_URL || 'https://jateen1906-ship-it.itch.io/defuse-saboteur';
