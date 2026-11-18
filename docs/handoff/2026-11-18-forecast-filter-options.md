# Manufacturer forecast filter choices (Release 2)

`GET /api/v1/forecast/options` uses the same database authorization and sealed edition as the forecast list. It requires both `expectedAccountId` and `expectedOrganizationId` from the current browser session. If the list supplied an edition, send `editionId` with each options request. A change returns `409 forecast_page_changed`; a stale identity returns `409 forecast_account_changed`. Responses are private and must not be cached.

Pick one `dimension`: `commodity`, `subcommodity`, `unit`, `group`, or `type`. The subcommodity dimension may include a `commodityId` from the current edition. The type dimension may include a `groupId` from its current approved mappings. A parent from a different hierarchy or an unpublished edition is invalid. `q` matches the localized option name. `page` defaults to 1, and `size` defaults to 25 (maximum 100).

The response is `{items:[{id,name}],nextPage:number|null}`. Forecast commodity, subcommodity and unit names come from the frozen labels used by published lines. A–E and type choices come only from approved live mappings to those published subcommodities. Names are localized; the route never exposes draft names, aliases, provenance, approval identities, or the contents of forecast rows.
