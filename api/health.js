'use strict';
const { handle } = require('../lib/core');
module.exports = (req, res) => handle('health', req, res);
module.exports.config = { api: { bodyParser: false } };
