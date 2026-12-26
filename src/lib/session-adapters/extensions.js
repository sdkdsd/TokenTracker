"use strict";

// Add an audited, local module here. No directory scanning or user-provided
// module paths: malformed transcripts must never load executable code.
module.exports = [
  require("./doubao"),
  require("./workbuddy"),
];
