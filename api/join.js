'use strict';
const { handle } = require('../lib/core');
module.exports = (req, res) => handle('join', req, res);
module.exports.config = { api: { bodyParser: false } };
