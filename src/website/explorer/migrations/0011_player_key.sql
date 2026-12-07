-- kanban #4367 (audit faucet a10-1-2, gap in #2540/#2758/#2985): the default marked-hidden filter matched each row's player key with
-- lower(json_extract(json, '$.entry.player')) - a parse of the row's whole stored json (14.5 KB on average, #1459) for every row a page walked,
-- and a page walks every marked (bot) row newer than its limit+1 unmarked ones, on each request. The key is kept in its own column, written
-- once when the row is written ('' when the row names no player); rows stored before this are filled by the minute's read (fillPlayerKeys),
-- and until then read from the json as before.
ALTER TABLE txs ADD COLUMN player TEXT;
CREATE TRIGGER IF NOT EXISTS txs_player_ins AFTER INSERT ON txs BEGIN
  UPDATE txs SET player = COALESCE(lower(json_extract(NEW.json, '$.entry.player')), '') WHERE id = NEW.id;
END;
CREATE TRIGGER IF NOT EXISTS txs_player_upd AFTER UPDATE OF json ON txs BEGIN
  UPDATE txs SET player = COALESCE(lower(json_extract(NEW.json, '$.entry.player')), '') WHERE id = NEW.id;
END;
CREATE INDEX IF NOT EXISTS txs_player_unfilled ON txs (id) WHERE player IS NULL;
