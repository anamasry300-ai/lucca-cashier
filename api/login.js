'use strict';
const { handle } = require('../lib/core');
module.exports = (req, res) => handle('login', req, res);
module.exports.config = { api: { bodyParser: false } };
