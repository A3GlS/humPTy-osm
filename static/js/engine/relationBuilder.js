// From a calculated route to the relation's member list, and to the osmChange
// document that updates the relation (and splits ways where the route uses
// only part of one).
import { ERROR_RELATION_CONFLICT, ERROR_RELATIONS_NOT_UPDATED, ERROR_WAY_CONFLICT } from "./codes.js"
import { CHANGESET_ID_PLACEHOLDER, CREATED_BY } from "./config.js"
import { elementId, splitElementId } from "./elementId.js"
import { ApiError, AssertionError } from "./errors.js"
import { KIND_ALL_PIECES, relationKind, relationLabel, relationTags, updateMembers } from "./parentRelations.js"
import { buildXml } from "./xml.js"

// Route pieces "1_1_3", "1_2_3", "1_3_3" in a row are the whole way "1".
const unsplitWayIds = (wayIds) => {
    const parts = wayIds.map(splitElementId)
    const whitelist = new Set()
    const blacklist = []

    // pass 1: which ways are used whole, and in one go?
    for (let i = 0; i < parts.length; ) {
        const part = parts[i]

        // not a piece
        if (part.extraNum === null) {
            i += 1
            continue
        }

        // all its pieces, one after the other, forwards or backwards: not the
        // same piece twice, as out to a turning circle and back
        // (https://github.com/watmildon/humPTy-osm/issues/37)
        const run = parts.slice(i, i + part.maxNum)
        const forwards = run.every((other, k) => other.id === part.id && other.extraNum === k + 1)
        const backwards = run.every((other, k) => other.id === part.id && other.extraNum === part.maxNum - k)

        if (run.length < part.maxNum || !(forwards || backwards)) {
            blacklist.push(part.id)
            i += 1
            continue
        }

        whitelist.add(part.id)
        i += part.maxNum
    }

    for (const id of blacklist) whitelist.delete(id)

    // pass 2
    const result = []
    for (let i = 0; i < parts.length; ) {
        const part = parts[i]
        if (!whitelist.has(part.id)) {
            result.push(wayIds[i])
            i += 1
        } else {
            result.push(elementId(part.id))
            i += part.maxNum
        }
    }
    return result
}

// members: [{ id, type, role }]
export const getRelationMembers = (relation) => relation.members.map((m) => ({ id: elementId(m.ref), type: m.type, role: m.role }))

export const isRoundtrip = (route) => (route.tags.roundtrip ?? "no") === "yes"

// The route's members in PTv2 order: stops and platforms, then ways. Existing
// roles are kept where they still fit.
export const buildMembers = (route, relationMembers) => {
    const existing = new Map(relationMembers.map((m) => [m.id, m]))
    const roundtrip = isRoundtrip(route)

    const members = []
    let lastStopMember = null
    let lastPlatformMember = null

    const stopMember = (stop, kind, suffix) => {
        let role = kind + suffix
        const member = existing.get(stop.id)
        if (member?.role.startsWith(role)) role = member.role
        if (roundtrip && (role === `${kind}_entry_only` || role === `${kind}_exit_only`)) role = kind
        return { id: stop.id, type: stop.type, role: role }
    }

    for (const [i, collection] of route.busStops.entries()) {
        lastStopMember = null
        lastPlatformMember = null
        const suffix = i === 0 ? "_entry_only" : i === route.busStops.length - 1 ? "_exit_only" : ""

        if (collection.stop) members.push((lastStopMember = stopMember(collection.stop, "stop", suffix)))
        if (collection.platform) members.push((lastPlatformMember = stopMember(collection.platform, "platform", suffix)))
    }

    // a roundtrip also starts with its last stop; order: stop, platform
    if (roundtrip && members.length > 0) {
        if (lastPlatformMember) members.unshift(lastPlatformMember)
        if (lastStopMember) members.unshift(lastStopMember)
    }

    for (const wayId of unsplitWayIds(route.ways.map((routeWay) => routeWay.way.id))) {
        const member = existing.get(wayId)
        const role = member && !["route", "forward", "backward"].includes(member.role) ? member.role : ""
        members.push({ id: wayId, type: "way", role: role })
    }

    return members
}

const stripMetadata = (element, includeChangesetId) => {
    delete element["@timestamp"]
    delete element["@user"]
    delete element["@uid"]
    if (includeChangesetId) element["@changeset"] = CHANGESET_ID_PLACEHOLDER
    else delete element["@changeset"]
}

const hasEndNode = (way, nodeId) => way.nd[0]["@ref"] === nodeId || way.nd[way.nd.length - 1]["@ref"] === nodeId

// Updates the other relations of the split ways, as parentRelations.js
// describes: changes the relations of `parents`. -> { relations: the changed
// ones, problems: [{ relation, tags, problem, invalid }] for those left as
// they are, which this editor does not update }
const updateRelationsAfterSplit = (ignoreRelationId, splitWays, parents, piecesByWay, wayById, uniqueIds, nativeIds) => {
    const result = new Map()
    const problems = []
    const kinds = new Map() // relation id -> its kind, once it has been looked at

    // the pieces of each split way, in order, with the ids they get
    const orderedPieces = (wayId) => [...piecesByWay.get(wayId)].sort((a, b) => a[0] - b[0]).map(([, id]) => id)
    const pieceLists = new Map(splitWays.map((wayId) => [wayId, orderedPieces(wayId).map((id) => ({ id: uniqueIds.get(id) ?? id, nodes: wayById.get(id).nodes }))]))
    const nodesOf = (wayId) => {
        if (pieceLists.has(wayId)) return joinedNodes(pieceLists.get(wayId))
        const way = parents.ways.get(wayId)
        return way?.nd?.length ? way.nd.map((nd) => Number(nd["@ref"])) : null
    }

    // a relation of a kind that takes one piece: all its split ways at once
    const updateOnePiece = (relation, kind, tags) => {
        const members = relation.member.map((m) => ({ type: m["@type"], ref: m["@ref"], role: m["@role"] }))
        const updated = updateMembers(kind, tags, members, nodesOf, pieceLists)
        if (updated.problem) {
            problems.push({ relation, tags, problem: updated.problem, invalid: updated.invalid })
            return
        }
        if (updated.members === members) return
        relation.member = updated.members.map((m) => ({ "@type": m.type, "@ref": m.ref, "@role": m.role }))
        result.set(relation["@id"], relation)
    }

    for (const wayId of splitWays) {
        const pieces = orderedPieces(wayId)

        for (const relation of parents.relations.get(wayId) ?? []) {
            if (relation["@id"] === ignoreRelationId) continue

            if (!kinds.has(relation["@id"])) {
                const tags = relationTags(relation)
                const kind = relationKind(tags)
                kinds.set(relation["@id"], kind)
                if (kind === null) problems.push({ relation, tags, problem: null, invalid: false })
                else if (kind !== KIND_ALL_PIECES) updateOnePiece(relation, kind, tags)
            }
            if (kinds.get(relation["@id"]) !== KIND_ALL_PIECES) continue

            result.set(relation["@id"], relation)
            const members = relation.member

            // a neighbouring member, if it is a way with known nodes
            const neighbourWay = (index) => {
                const entry = members[index]
                if (!entry || entry["@type"] !== "way") return null
                const way = parents.ways.get(nativeIds.get(entry["@ref"]) ?? entry["@ref"])
                return way?.nd?.length ? way : null
            }

            for (let memberIndex = 0; memberIndex < members.length; ) {
                const member = members[memberIndex]
                if (!(member["@ref"] === wayId && member["@type"] === "way")) {
                    memberIndex += 1
                    continue
                }

                const role = member["@role"]
                const ordered = [...pieces]
                let firstNode = wayById.get(ordered[0]).nodes[0]
                let lastNode = wayById.get(ordered[ordered.length - 1]).nodes.at(-1)

                const beforeWay = neighbourWay(memberIndex - 1)
                const afterWay = neighbourWay(memberIndex + 1)

                // reverse is only valid for non-circular ways, e.g. not for roundabouts
                if (firstNode !== lastNode) {
                    if (beforeWay ? hasEndNode(beforeWay, lastNode) : afterWay && hasEndNode(afterWay, firstNode)) {
                        ordered.reverse()
                        ;[firstNode, lastNode] = [lastNode, firstNode]
                    }
                }

                // replace the original way in the member list with the pieces
                members.splice(memberIndex, 1)
                const insert = (pieceId) => {
                    members.splice(memberIndex, 0, { "@type": "way", "@ref": uniqueIds.get(pieceId) ?? pieceId, "@role": role })
                    memberIndex += 1
                }

                // Every piece goes in, so that the relation covers what it
                // covered before. A circular way may be entered at any of its
                // pieces: start at the one that touches the member before, and
                // go around once; with no member before, end at the one that
                // touches the member after. Any other way: in order (reversed
                // above to fit the members around it).
                let start = 0
                if (firstNode === lastNode && beforeWay) {
                    const found = ordered.findIndex((pieceId) => hasEndNode(beforeWay, wayById.get(pieceId).nodes[0]))
                    if (found >= 0) start = found
                } else if (firstNode === lastNode && afterWay) {
                    const found = ordered.findIndex((pieceId) => hasEndNode(afterWay, wayById.get(pieceId).nodes.at(-1)))
                    if (found >= 0) start = (found + 1) % ordered.length
                }
                for (let k = 0; k < ordered.length; k++) insert(ordered[(start + k) % ordered.length])
            }
        }
    }

    return { relations: [...result.values()], problems }
}

// The nodes of a way from those of its pieces, which share their end nodes.
const joinedNodes = (pieces) => pieces.flatMap((piece, i) => (i === 0 ? piece.nodes : piece.nodes.slice(1)))

// The OSM ways a route splits: those with pieces among its members or among
// the leftover pieces. -> { splitWays: Set of OSM way ids, piecesByWay: Map of
// OSM way id -> Map of piece number -> piece id }
export const findSplitWays = (route) => {
    const splitWays = new Set()
    const piecesByWay = new Map()
    for (const item of [...(route.members ?? []), ...(route.extraWaysToUpdate ?? [])]) {
        const parts = splitElementId(item.id)
        if (parts.extraNum === null) continue
        splitWays.add(parts.id)
        if (!piecesByWay.has(parts.id)) piecesByWay.set(parts.id, new Map())
        piecesByWay.get(parts.id).set(parts.extraNum, item.id)
    }
    return { splitWays, piecesByWay }
}

// Does the route split any OSM way?
export const splitsWays = (route) => findSplitWays(route).splitWays.size > 0

const routeWaysById = (route) => new Map([...route.ways.map((routeWay) => routeWay.way), ...route.extraWaysToUpdate].map((way) => [way.id, way]))

// The other relations of the ways a route splits that would be left as they
// are, because this editor does not update them (see parentRelations.js).
// parents: what source.queryParents gave for the sorted split way ids.
// -> [{ relation, tags, problem, invalid }]
export const splitRelationProblems = (relationId, route, parents) => {
    const { splitWays, piecesByWay } = findSplitWays(route)
    if (splitWays.size === 0) return []
    const splitWayIds = [...splitWays].sort((a, b) => a - b)
    return updateRelationsAfterSplit(relationId, splitWayIds, structuredClone(parents), piecesByWay, routeWaysById(route), new Map(), new Map()).problems
}

// Builds the osmChange document for a route with members (see api.js).
// source: Overpass or Postpass, for the relations of ways that are split.
// baseVersion: the version of the relation that the route was made from, or
// null to take the relation as it is now.
//
// The change is built on what was downloaded, and replaces what is on
// OpenStreetMap now. Where the two differ, someone else's work would be lost,
// so the change is refused: for the relation, and for each way that is split.
//
// The other relations of split ways that this editor does not update (see
// parentRelations.js) are left out of the change; with refuseUnsupported
// (for uploading) the change is refused instead.
export const buildOsmChange = async (relationId, route, includeChangesetId, source, osm, baseVersion = null, refuseUnsupported = false) => {
    // which route members and leftover pieces are pieces of a split way?
    const { splitWays, piecesByWay } = findSplitWays(route)
    const uniqueIds = new Map() // piece id -> the OSM id it gets: the way's own for piece 1, a new (negative) one otherwise
    const nativeIds = new Map() // new (negative) id -> OSM way id
    let nextUniqueId = -1

    for (const item of [...route.members, ...route.extraWaysToUpdate]) {
        const parts = splitElementId(item.id)
        if (parts.extraNum === null) continue
        if (uniqueIds.has(item.id)) continue
        if (parts.extraNum === 1) uniqueIds.set(item.id, parts.id)
        else {
            uniqueIds.set(item.id, nextUniqueId)
            nativeIds.set(nextUniqueId, parts.id)
            nextUniqueId -= 1
        }
    }

    for (const group of piecesByWay.values()) {
        if (!group.has(1) || group.size !== splitElementId(group.get(1)).maxNum)
            throw new AssertionError(`Split ways are not complete: ${[...group].map(([k, v]) => `${k}=${v}`).join(", ")}`)
    }

    const relationPromise = osm.getRelationXml(relationId)
    relationPromise.catch(() => {}) // awaited at the end

    const change = {
        osmChange: {
            "@version": "0.6",
            "@generator": CREATED_BY,
            create: { way: [] },
            modify: { way: [], relation: [] },
        },
    }

    if (splitWays.size > 0) {
        // sorted: it decides the order of the result
        const splitWayIds = [...splitWays].sort((a, b) => a - b)
        const parentsPromise = source.queryParents(splitWayIds)
        parentsPromise.catch(() => {})
        const ways = await osm.getWaysXml(splitWayIds)

        const wayById = routeWaysById(route)

        // the split ways as they are on OpenStreetMap now
        for (const wayData of ways) {
            const wayId = Number(wayData["@id"])
            stripMetadata(wayData, includeChangesetId)

            // The pieces are of the way as it was downloaded. They replace
            // its nodes, so it must still have those nodes, in that order.
            const numbered = piecesByWay.get(wayId)
            const downloaded = joinedNodes([...numbered.keys()].sort((a, b) => a - b).map((extraNum) => wayById.get(numbered.get(extraNum))))
            const current = [wayData.nd ?? []].flat().map((nd) => Number(nd["@ref"]))
            if (current.length !== downloaded.length || current.some((nodeId, i) => nodeId !== downloaded[i]))
                throw new ApiError(409, `Conflict: Way ${wayId} was modified on OpenStreetMap after it was downloaded.`, ERROR_WAY_CONFLICT, { type: "way", id: wayId })

            for (const [extraNum, pieceId] of numbered) {
                const piece = wayById.get(pieceId)
                const newData = { ...wayData, nd: piece.nodes.map((nodeId) => ({ "@ref": nodeId })) }

                if (extraNum === 1) {
                    // the first piece keeps the way's id
                    change.osmChange.modify.way.push(newData)
                } else {
                    newData["@id"] = uniqueIds.get(pieceId)
                    delete newData["@version"]
                    change.osmChange.create.way.push(newData)
                }
            }
        }

        // the other relations these ways are members of
        const parents = structuredClone(await parentsPromise)
        const updated = updateRelationsAfterSplit(relationId, splitWayIds, parents, piecesByWay, wayById, uniqueIds, nativeIds)
        if (refuseUnsupported && updated.problems.length > 0) {
            const labels = updated.problems.map(({ relation, tags }) => relationLabel(relation, tags))
            throw new ApiError(
                409,
                `Not uploaded: the route splits ways of relations that this editor does not update (${labels.join(", ")}). Export the change and edit them in another editor.`,
                ERROR_RELATIONS_NOT_UPDATED,
                { type: "relation", id: updated.problems[0].relation["@id"] },
            )
        }
        for (const parent of updated.relations) {
            stripMetadata(parent, includeChangesetId)
            change.osmChange.modify.relation.push(parent)
        }
    }

    const relationData = await relationPromise
    const currentVersion = Number(relationData["@version"])
    if (baseVersion != null && currentVersion !== Number(baseVersion))
        throw new ApiError(
            409,
            `Conflict: Relation ${relationId} was modified on OpenStreetMap after it was loaded (version ${baseVersion}, now ${currentVersion}).`,
            ERROR_RELATION_CONFLICT,
            { type: "relation", id: Number(relationId) },
        )
    stripMetadata(relationData, includeChangesetId)
    relationData.member = route.members.map((member) => ({
        "@type": member.type,
        "@ref": uniqueIds.get(member.id) ?? member.id,
        "@role": member.role,
    }))
    // members before tags, as OpenStreetMap writes them
    if ("tag" in relationData) {
        const tag = relationData.tag
        delete relationData.tag
        relationData.tag = tag
    }
    change.osmChange.modify.relation.push(relationData)

    return buildXml(change, { pretty: !includeChangesetId })
}
