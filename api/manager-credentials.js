'use strict';
const { handle } = require('../lib/core');
module.exports = (req, res) => handle('manager-credentials', req, res);
module.exports.config = { api: { bodyParser: false } };
