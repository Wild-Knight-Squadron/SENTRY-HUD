"use strict";

/* Ported and modified from IRIS 2.2.0 (Niteb1rd, commit 49491d3, file Core/Detection/PlateColor.cs) by Wild Knight Squadron, 2026-12-07.
 * Copyright (C) 2025-2026 Wild Knight Squadron and contributors. Portions Copyright (C) Niteb1rd (IRIS), GPL-3.0.
 * SPDX-License-Identifier: GPL-3.0-only */

/* Plate colour classification lives in confirm.js (ported from Core/Detection/PlateColor.cs).
 * This module is the stable public entry point the overlay reader uses. */

const { classifyColor, defaultPlateColorSettings, hueSaturation, sameTint } = require("./confirm.js");

module.exports = { classifyColor, defaultPlateColorSettings, hueSaturation, sameTint };
