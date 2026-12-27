-- Read-only post-migration checks; never modifies messages or manual state.
SELECT name, type FROM sqlite_master
WHERE name LIKE 'vk_manual_%' OR name LIKE 'idx_vk_%'
ORDER BY name;
PRAGMA table_info('vk_chat_messages');
PRAGMA index_info('idx_vk_messages_peer_date_cmid');
PRAGMA quick_check;
EXPLAIN QUERY PLAN SELECT * FROM vk_chat_messages
WHERE peer_id=__RUNTIME_CHAT_001__ AND date>=1792458000 AND date<1792544400
ORDER BY date,conversation_message_id LIMIT 500;
