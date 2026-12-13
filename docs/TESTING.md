# Testing

```sh
npm test                                  # everything below, under Node
npm run check                             # syntax, imports and layering of every script
node tests/browser_smoke.mjs              # the whole page in headless Chrome or Edge, downloading with Postpass
node tests/browser_smoke.mjs --overpass   # the same, downloading with Overpass
```

`npm test` and `npm run check` run on GitHub for every push and pull request, on Node 24.

## The test files

`npm test` runs the files named `tests/test_*.mjs`. Each says at the top what it covers. They
are of these kinds:

| Kind | Where to start |
|---|---|
| The engine's building blocks: spatial search, assignment, name matching, grid arithmetic, XML | `test_spatial.mjs`, `test_text.mjs` |
| The engine's methods with a fake network: both download sources, Overpass failover, error messages, finding routes in a box, the upload sequence | `test_engine_api.mjs`, `test_postpass.mjs` |
| A route on a tiny made-up map: loading, routing, members, roles, warnings and the osmChange. Larger subjects have files of their own, such as how ways are cut, the relation's own members, light rail and the driving side | `test_route.mjs` |
| The other relations of a way the route splits, on the [test maps](#test-maps) | `test_restrictions.mjs` |
| Real routes with [recorded traffic](#recorded-routes), compared with stored results. Skipped without the recordings | `test_parity.mjs` |
| Page code that needs no page (`static/js/core/`): the editing session, undo, drafts, the two queues, the list of routes found, text made from OpenStreetMap data | `test_session.mjs` |

## The check

`npm run check` covers what the tests cannot reach. The tests only load the modules that run
under Node, so the check parses every script, makes sure every import names a file and an export
that exist, and holds the layers apart: `engine/` imports nothing outside itself, `core/` only
itself and the engine, both must load without a page, and no modules may import each other in a
circle.

## The browser smoke test

`tests/browser_smoke.mjs` runs the whole page in headless Chrome or Edge. It talks to real
servers, so it is run by hand: the OpenStreetMap API, and for the map data the Postpass server
in `config.js`, which has been the steadier choice. With
`--overpass` it uses Overpass instead: the servers the development server is given (see
[Run locally](../DEVELOPING.md#run-locally)), and otherwise the public one in `config.js`.

## Test maps

`tests/testdata-*.osm` are small made-up maps in JOSM's format, to open and edit in JOSM. Each case
is a bus route tagged `_test_id`, with `_test_notes` (what the case is), `_test_edit` (what to change
in the editor) and `_test_expected` (what should come of it); the other relations of a case carry the
same `_test_id` and a `_test_label`, and `_test_split=yes` marks the node where a way gets split.
Where no node is marked, the edit is to deselect the pieces the route does not use.
Search for `_test_id=5` in JOSM to find a case. The ids are negative, as for new objects in JOSM, and
the files say `upload='never'` so that JOSM will not upload them. The tests give the objects positive
ids when they load a map.

| File | Cases |
|---|---|
| `testdata-restrictions.osm` | Relations the engine updates when it splits a way |
| `testdata-restrictions-invalid.osm` | Broken relations, and ones it does not update: it warns and leaves them alone |
| `testdata-roundabouts.osm` | A roundabout (a closed way) that the route goes only part-way round: the other relations it belongs to |
| `testdata-roundabouts-lhd.osm` | The same in England, where traffic keeps to the left: mirrored, with the roundabouts drawn clockwise |

Next to each map, `*-after.osm` is the same map after the engine has run every case on it: the
route shortened as its `_test_edit` says, the change applied, unchanged cases included. Objects the
change touched are tagged `_test_change=modified` or `created`, and a route that got warnings about
other relations `_test_warnings` (`A relation_invalid`: the relation labelled A). Open both in JOSM
to review a case. `node tools/build-after-maps.mjs` writes them again; run it after changing a map or
what the engine does with one, and review the difference. `test_restrictions.mjs` fails while they
are out of date.

## Recorded routes

The parity test needs recordings, which are not in the repository (they are OpenStreetMap data,
and large):

```sh
node tests/parity/run.mjs record                           # query live servers, store tests/fixtures/
node tests/parity/run.mjs replay tests/out/reference.json  # the results to compare with from now on
```

`record` queries real servers for the routes listed in
[tests/parity/scenarios.mjs](../tests/parity/scenarios.mjs). Each route is loaded, calculated,
exported, shortened so that a way has to be split, exported again, and extended with a newly
downloaded area. `replay` runs the same steps on the recordings. Store its results as the
reference when the engine is in a state you trust; `npm test` then reports any step whose result
changes.

When the engine starts to read something new from the OpenStreetMap API, `node tests/parity/run.mjs topup`
adds just those reads to the recordings (elements by id and `relation/{id}/full.json`, from
api.openstreetmap.org, read-only) and changes nothing that is there; anything else missing stops
it without saving, unless `--known results.json` shows that step failing the same way already, and
nothing is added for a step that fails.
What it adds is OpenStreetMap as it is on the day it runs, not on the day of the recording.

## Where the stored results come from

The stored results are this engine's own output at a moment it was trusted, so the test catches
change, not error. They began as a match with the original: at the time of the rewrite the
engine matched the original server's Python code on every step of all six routes, up to the last
digit of floating point numbers. The engine has changed on purpose since then
(see [How this differs from OSM Relatify](../DEVELOPING.md#how-this-differs-from-osm-relatify)),
and the results have been stored again whenever its output did.

## Routes to try by hand

[TEST-ROUTES.md](TEST-ROUTES.md) lists live routes to open in the editor: one of each vehicle,
several cities, left-hand traffic, and the routes the parity test records.
