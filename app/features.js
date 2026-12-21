// Which parts of the app are switched on.
//
// The Exploration Logger is not ready to ship: run from source it is on, but
// the installed app is the Sell Planner only. To ship it, set `explorer` to
// true. To try an installed build with it, start that build with the
// environment variable EVE_TOOL_EXPLORER=1.
const { app } = require('electron');

const features = {
  explorer: !app.isPackaged || process.env.EVE_TOOL_EXPLORER === '1',
};

// Passed to every page on its command line; preload.js reads it back.
const featureArgs = () => [`--eve-tool-features=${Object.keys(features).filter((k) => features[k]).join(',')}`];

module.exports = { features, featureArgs };
