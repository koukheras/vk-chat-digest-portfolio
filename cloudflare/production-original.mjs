
export default {
  async fetch(request, env) {

    // API for n8n: read VK messages from D1
    if (
      request.method === "GET" &&
      new URL(request.url).pathname === "/messages"
    ) {
      const jsonResponse = (body, status = 200) =>
        new Response(JSON.stringify(body), {
          status,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "no-store"
          }
        });

      // Authentication
      if (
        !env.DIGEST_API_TOKEN ||
        request.headers.get("Authorization") !==
          `Bearer ${env.DIGEST_API_TOKEN}`
      ) {
        return jsonResponse({ error: "Unauthorized" }, 401);
      }

      const url = new URL(request.url);

      const rawPeerId = url.searchParams.get("peer_id");
      const rawAfter = url.searchParams.get("after_cmid") ?? "0";
      const rawLimit = url.searchParams.get("limit") ?? "500";

      if (
        !rawPeerId ||
        !/^\d+$/.test(rawPeerId) ||
        !/^\d+$/.test(rawAfter) ||
        !/^\d+$/.test(rawLimit)
      ) {
        return jsonResponse({ error: "Invalid parameters" }, 400);
      }

      const peerId = Number(rawPeerId);
      const afterCmid = Number(rawAfter);
      const requestedLimit = Number(rawLimit);

      if (
        !Number.isSafeInteger(peerId) ||
        peerId < __RUNTIME_CHAT_002__ ||
        !Number.isSafeInteger(afterCmid) ||
        !Number.isSafeInteger(requestedLimit) ||
        requestedLimit < 1
      ) {
        return jsonResponse({ error: "Invalid parameters" }, 400);
      }

      const limit = Math.min(requestedLimit, 1000);

      try {
        const result = await env.DB.prepare(`
          SELECT
            peer_id,
            conversation_message_id,
            event_id,
            date,
            from_id,
            text,
            attachments_json,
            reply_json,
            fwd_json
          FROM vk_chat_messages
          WHERE peer_id = ?
            AND conversation_message_id > ?
          ORDER BY conversation_message_id ASC
          LIMIT ?
        `).bind(peerId, afterCmid, limit).all();

        const messages = result.results ?? [];

        return jsonResponse({
          messages,
          count: messages.length,
          next_after_cmid: messages.length
            ? messages[messages.length - 1].conversation_message_id
            : afterCmid
        });

      } catch (error) {
        console.error("D1 read failed:", String(error));
        return jsonResponse({ error: "Database error" }, 500);
      }
    }

    if (request.method === "GET") {
      return new Response("VK webhook is alive!");
    }

    if (request.method !== "POST") {
      return new Response("Method not allowed", {
        status: 405
      });
    }

    let data;

    try {
      data = await request.json();
    } catch {
      return new Response("Invalid JSON", {
        status: 400
      });
    }

    // VK server confirmation
    if (data.type === "confirmation") {
      if (!env.VK_CONFIRMATION_CODE) {
        return new Response("Not configured", {
          status: 503
        });
      }
      return new Response(env.VK_CONFIRMATION_CODE);
    }

    // Verify VK callback secret
    if (
      !env.VK_CALLBACK_SECRET ||
      data.secret !== env.VK_CALLBACK_SECRET
    ) {
      console.warn("Unauthorized callback");
      return new Response("Forbidden", {
        status: 403
      });
    }

    // Accept other event types without storing them
    if (data.type !== "message_new") {
      return new Response("ok");
    }

    const message = data.object?.message;

    if (!message) {
      console.warn("Missing message object");
      return new Response("Invalid message", {
        status: 400
      });
    }

    const peerId = Number(message.peer_id);
    const cmid = Number(message.conversation_message_id);

    // Store only group conversations
    if (
      !Number.isSafeInteger(peerId) ||
      peerId < __RUNTIME_CHAT_002__
    ) {
      return new Response("ok");
    }

    if (!Number.isSafeInteger(cmid) || cmid <= 0) {
      console.warn("Invalid conversation message ID");
      return new Response("Invalid cmid", {
        status: 400
      });
    }

    try {
      const result = await env.DB.prepare(`
        INSERT OR IGNORE INTO vk_chat_messages (
          peer_id,
          conversation_message_id,
          event_id,
          date,
          from_id,
          text,
          attachments_json,
          reply_json,
          fwd_json
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).bind(
        peerId,
        cmid,
        data.event_id ?? null,
        message.date ?? null,
        message.from_id ?? null,
        message.text ?? "",
        JSON.stringify(message.attachments ?? []),
        JSON.stringify(message.reply_message ?? null),
        JSON.stringify(message.fwd_messages ?? [])
      ).run();

      console.log(JSON.stringify({
        status: result.meta.changes > 0
          ? "saved"
          : "duplicate",
        peer_id: peerId,
        cmid: cmid
      }));

      return new Response("ok");

    } catch (error) {
      console.error("D1 write failed", {
        error: String(error),
        peer_id: peerId,
        cmid: cmid
      });

      // Allow VK to retry failed delivery
      return new Response("Storage unavailable", {
        status: 500
      });
    }
  }
};
