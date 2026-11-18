# Published forecast for manufacturers (Release 2)

`GET /api/v1/forecast` implements the read side of FC-01–07 and FC-09. It sends `Cache-Control: private, no-store`. It has no product-level request, write, comment, print, export, or attachment route. The file and AGAR workflows remain separate.

Each page rechecks an active manufacturer account in its own organization, the current database Forecast policy, its Verified profile, and the current NDA acceptance attached to that profile. It supports both direct evidence and the historical bridge to canonical account evidence. A new NDA closes reads until accepted. The guarded database operation uses READ COMMITTED with the same publication keys as the NDA and edition writers. The app role does not receive table or view rights on the forecast.

The edition contains the horizon and an ID. Rows include only the signed-off display columns, opaque line IDs for pagination, and whether an approved manufacturer classification exists. Quantities are decimal strings. Names use the requested language (default: the account language); if the frozen edition contains no name for that language, the server falls back to an available frozen name or the dictionary code. Forecast source descriptions are shown as supplied in the prepared source, without machine translation.

- `q`: literal case-insensitive search of displayed descriptions, KPVED names, and localized classification and unit names.
- `tnVedPrefix`, `kpvedPrefix`: anchored code prefixes, preserving leading zeros.
- `commodityId`, `subcommodityId`, `unitId`: the forecast's own hierarchy and units.
- `groupId`, `typeId`: manufacturer A–E/type filters over an explicitly approved crosswalk. A line without a mapping remains visible in its own category.
- `size`: 1–100 (default 50); `cursor`: the opaque continuation cursor from the previous page.
- `expectedAccountId` and `expectedOrganizationId`: both or neither. The browser sends both from its latest session identity. A stale tab gets `409 forecast_account_changed` before the API returns any profile/NDA status or forecast rows.

Use the same filters with a cursor. A new edition, legal version, language, or effective crosswalk requires starting at the first page (`409 forecast_page_changed`). The cursor never opens an archive. A verified manufacturer with current NDA sees an empty state if no edition is sealed.

This slice adds migration 0049 with a native read entry point and the edition/line index. It adds no mapping editor or web screen; the next UI needs localized result/locked/empty states and gated filter choices. It does not add real forecast data or affect production.
