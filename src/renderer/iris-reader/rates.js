"use strict";

/* Ported and modified from IRIS 2.2.0 (Niteb1rd, commit 49491d3, file Core/Pipeline/PipelineRates.cs) by Wild Knight Squadron, 2026-12-07.
 * Copyright (C) 2025-2026 Wild Knight Squadron and contributors. Portions Copyright (C) Niteb1rd (IRIS), GPL-3.0.
 * SPDX-License-Identifier: GPL-3.0-only */

/* Pipeline rate presets live in confirm.js (ported from Core/Pipeline/PipelineRates.cs).
 * This module is the stable public entry point. */

const { PipelineRates, ratesFor, ratesDescribe, ratesParseOverride, RATE_NAMES } = require("./confirm.js");

module.exports = { PipelineRates, ratesFor, ratesDescribe, ratesParseOverride, RATE_NAMES };
