// Values discovered at startup (bot / owner usernames).
// kickAds: set by the scheduler, starts sending a queued ad right away.
// health: technical counters shown on the owner's system screen (see services/system.js).
module.exports = {
  botUsername: '',
  ownerUsername: '',
  kickAds: null,
  health: { startedAt: Date.now(), updates: { count: 0, ms: 0 }, errors: { count: 0, last: null }, jobs: {} },
};
