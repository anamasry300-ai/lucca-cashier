'use strict';
const { handle } = require('../lib/core');
module.exports = (req, res) => handle('setup', req, res);
module.exports.config = { api: { bodyParser: false } };
