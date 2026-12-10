-- 0003: vector tables for local embeddings (model: Xenova/paraphrase-multilingual-MiniLM-L12-v2, 384 dimensions).
--
-- NEVER VACUUM this database: memory has a text primary key, so its rowid is not stable across a
-- VACUUM, and memory_vec is keyed by memory.rowid. (doc_chunk.id is an INTEGER PRIMARY KEY, so it is stable.)
--
-- Vectors are cosine-distance, rowid-keyed: memory_vec by memory.rowid, doc_chunk_vec by doc_chunk.id.
-- Triggers drop a vector when its row goes, because replaceChunks deletes and re-inserts chunks and
-- doc_chunk ids can be reused: a stale vector must never be read as the new row's.
create virtual table memory_vec using vec0 (embedding float[384] distance_metric=cosine);
create virtual table doc_chunk_vec using vec0 (embedding float[384] distance_metric=cosine);

create trigger doc_chunk_vec_delete after delete on doc_chunk begin
  delete from doc_chunk_vec where rowid = old.id;
end;

create trigger memory_vec_delete after delete on memory begin
  delete from memory_vec where rowid = old.rowid;
end;
