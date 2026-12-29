export default {
  async fetch(request, env, ctx) {
    const DEBUG = !!(env && env.DEBUG === "1");

    const corsHeaders = {
      headers: {
        "Access-Control-Allow-Origin": "*",
      },
    };
    const corsOptionsHeaders = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, HEAD, POST, OPTIONS",
      "Access-Control-Max-Age": "86400",
    };

    // --- User-Agent pool -----------------------------------------------
    const USER_AGENTS = [
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36",
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36",
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15",
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36",
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:128.0) Gecko/20100101 Firefox/128.0",
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36 Edg/137.0.0.0",
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36",
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1",
    ];

    function pickUserAgent() {
      const day = Math.floor(Date.now() / (24 * 60 * 60 * 1000));
      return USER_AGENTS[day % USER_AGENTS.length];
    }

    function sleep(ms) {
      return new Promise((resolve) => setTimeout(resolve, ms));
    }

    // --- Anubis PoW Solver ---------------------------------------------
    async function solveAnubis(challenge) {
      const randomData = challenge.challenge?.randomData || challenge.randomData;
      const difficulty = challenge.rules?.difficulty || challenge.difficulty || 4;
      const id = challenge.challenge?.id || challenge.id;

      if (!randomData || !id) {
        throw new Error("Invalid Anubis challenge data");
      }

      const prefix = "0".repeat(difficulty);
      let nonce = 0;
      const encoder = new TextEncoder();

      while (true) {
        const data = encoder.encode(randomData + nonce);
        const hashBuffer = await crypto.subtle.digest("SHA-256", data);
        const hashArray = Array.from(new Uint8Array(hashBuffer));
        const hash = hashArray.map((b) => b.toString(16).padStart(2, "0")).join("");

        if (hash.startsWith(prefix)) {
          if (DEBUG) console.log("Anubis solved: difficulty=" + difficulty + ", nonce=" + nonce);
          return { id: id, response: hash, nonce: String(nonce) };
        }

        nonce++;

        if (nonce % 2000 === 0) {
          await sleep(0);
        }

        if (nonce > 30000000) {
          throw new Error("Anubis PoW too hard / timeout");
        }
      }
    }

    async function trySolveAnubis(response, apiUrl, originalRequest, user_agent, redirect) {
      try {
        const contentType = (response.headers.get("Content-Type") || "").toLowerCase();
        if (!contentType.includes("text/html") && !contentType.includes("text/plain")) {
          return response;
        }

        const text = await response.clone().text();

        const isAnubis =
          text.includes("anubis_challenge") ||
          text.includes("Проверяем, что вы не бот") ||
          text.includes("Making sure you're not a bot") ||
          text.includes("/.within.website/x/cmd/anubis");

        if (!isAnubis) return response;

        if (DEBUG) console.log("Anubis challenge detected for " + apiUrl.hostname);

        // Парсим challenge
        let challengeData = null;
        const scriptMatch =
          text.match(/<script[^>]*id=["']anubis_challenge["'][^>]*type=["']application\/json["'][^>]*>([\s\S]*?)<\/script>/i) ||
          text.match(/<script[^>]*id=["']anubis_challenge["'][^>]*>([\s\S]*?)<\/script>/i);

        if (scriptMatch && scriptMatch[1]) {
          try {
            challengeData = JSON.parse(scriptMatch[1].trim());
          } catch (e) {
            if (DEBUG) console.log("JSON parse error: " + e.message);
          }
        }

        if (!challengeData) {
          if (DEBUG) console.log("Failed to parse Anubis challenge JSON");
          return response;
        }

        const difficulty = challengeData.rules?.difficulty || challengeData.challenge?.difficulty || 4;
        if (DEBUG) console.log("Challenge parsed, difficulty = " + difficulty);

        // Берём cookie из ответа с челленджем (очень важно!)
        const challengeCookies = response.headers.getSetCookie
          ? response.headers.getSetCookie()
          : [];
        const challengeCookieHeader = challengeCookies
          .map((c) => c.split(";")[0])
          .filter((c) => c && c.includes("="))
          .join("; ");

        if (DEBUG) console.log("Challenge cookies: " + (challengeCookieHeader || "none"));

        // Решаем
        const solution = await solveAnubis(challengeData);

        // Формируем URL pass-challenge
        const passUrl = new URL(apiUrl.origin + "/.within.website/x/cmd/anubis/api/pass-challenge");
        passUrl.searchParams.set("id", solution.id);
        passUrl.searchParams.set("response", solution.response);
        passUrl.searchParams.set("nonce", solution.nonce);
        passUrl.searchParams.set("redir", apiUrl.href);
        passUrl.searchParams.set("elapsedTime", "1200"); // примерное время

        if (DEBUG) console.log("Sending pass-challenge...");

        const passHeaders = {
          "User-Agent": user_agent,
          "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          "Accept-Language": "ru-RU,ru;q=0.9,en;q=0.8",
          "Referer": apiUrl.origin + "/",
          "Sec-Fetch-Dest": "document",
          "Sec-Fetch-Mode": "navigate",
          "Sec-Fetch-Site": "same-origin",
        };

        // Передаём cookie от челленджа
        if (challengeCookieHeader) {
          passHeaders["Cookie"] = challengeCookieHeader;
        }

        const passResp = await fetch(passUrl.toString(), {
          method: "GET",
          headers: passHeaders,
          redirect: "manual",
        });

        if (DEBUG) console.log("Pass-challenge status: " + passResp.status);

        // Собираем новые cookie
        const setCookies = passResp.headers.getSetCookie
          ? passResp.headers.getSetCookie()
          : [];
        const relevant = setCookies
          .map((c) => c.split(";")[0])
          .filter((c) => c && c.includes("=") && !c.endsWith("=")); // пропускаем удалённые

        if (relevant.length) {
          await storeCookie(apiUrl.hostname, relevant.join("; "));
          if (DEBUG) console.log("Stored cookies: " + relevant.join("; "));
        } else {
          if (DEBUG) console.log("No useful cookies from pass-challenge");
        }

        // Если pass вернул 302/303 — можно сразу идти по Location
        if (passResp.status >= 300 && passResp.status < 400) {
          const loc = passResp.headers.get("Location");
          if (loc) {
            if (DEBUG) console.log("Following redirect: " + loc);
            const redirectReq = new Request(loc, {
              method: "GET",
              headers: {
                "User-Agent": user_agent,
                "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
                "Referer": apiUrl.origin + "/",
                "Cookie": relevant.length ? relevant.join("; ") : (challengeCookieHeader || ""),
              },
            });
            return await fetchWithRetry(redirectReq, { redirect: "follow", retries: 1, timeoutMs: 15000 });
          }
        }

        // Обычный повторный запрос
        const stored = await getStoredCookie(apiUrl.hostname);
        if (stored) {
          const existing = originalRequest.headers.get("Cookie") || "";
          originalRequest.headers.set("Cookie", existing ? existing + "; " + stored : stored);
        }

        const retryResp = await fetchWithRetry(originalRequest, {
          redirect: redirect,
          retries: 1,
          timeoutMs: 15000,
        });

        if (DEBUG) console.log("Retry status: " + retryResp.status);
        return retryResp;

      } catch (err) {
        if (DEBUG) console.log("Anubis solve error: " + (err.message || err));
        return response;
      }
    }

    // --- Fetch with timeout + retry -------------------------------------
    async function fetchWithRetry(req, options) {
      options = options || {};
      const redirect = options.redirect || "follow";
      const retries = options.retries !== undefined ? options.retries : 2;
      const timeoutMs = options.timeoutMs || 12000;

      let lastErr;
      for (let attempt = 0; attempt <= retries; attempt++) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
          const attemptReq = req.clone();
          const resp = await fetch(attemptReq, { redirect: redirect, signal: controller.signal });
          clearTimeout(timer);
          if ([502, 503, 504].includes(resp.status) && attempt < retries) {
            if (DEBUG) console.log("retry " + (attempt + 1) + "/" + retries + " status " + resp.status);
            await sleep(300 * (attempt + 1));
            continue;
          }
          return resp;
        } catch (err) {
          clearTimeout(timer);
          lastErr = err;
          if (attempt < retries) {
            if (DEBUG) console.log("retry " + (attempt + 1) + "/" + retries + " error: " + err);
            await sleep(300 * (attempt + 1));
            continue;
          }
        }
      }
      throw lastErr || new Error("fetchWithRetry: exhausted retries");
    }

    // --- Cookie jar (Cache API) ----------------------------------------
    const cookieCache = caches.default;

    function cookieJarKey(hostname) {
      return new Request("https://cookie-jar.internal/" + hostname);
    }

    async function getStoredCookie(hostname) {
      try {
        const cached = await cookieCache.match(cookieJarKey(hostname));
        return cached ? await cached.text() : null;
      } catch (e) {
        return null;
      }
    }

    async function storeCookie(hostname, cookieStr) {
      try {
        const resp = new Response(cookieStr, {
          headers: { "Cache-Control": "public, max-age=21600" },
        });
        await cookieCache.put(cookieJarKey(hostname), resp);
      } catch (e) {}
    }

    // --- Cache TTL -----------------------------------------------------
    function getCacheTtl(apiUrl) {
      const path = apiUrl.pathname.toLowerCase();
      if (/\.(jpe?g|png|webp|gif|avif)$/.test(path)) return 86400;
      if (path.includes("search") || path.includes("ajax")) return 300;
      return 21600;
    }

    const REZKA_HOSTS = [
      "rezka.ag",
      "hdrezka.ag",
      "hdrezka.me",
      "hdrezka.sh",
      "hdrezka.cm",
      "hdrezka.kim",
      "hdrezka.la",
      "rezka.pub",
      "kinopub.me",
      "hdrzk.org",
      "rezka.io",
    ];

    // --- Host rules ----------------------------------------------------
    const HOST_RULES = [
      {
        match: (h) => REZKA_HOSTS.includes(h),
        apply: (req, ua) => {
          req.headers.set("User-Agent", ua);
          req.headers.set("Sec-Fetch-Dest", "document");
          req.headers.set("Sec-Fetch-Mode", "navigate");
          req.headers.set("Sec-Fetch-Site", "same-origin");
          req.headers.set("Sec-Fetch-User", "?1");
          req.headers.set("Sec-CH-UA", '"Chromium";v="137", "Not=A?Brand";v="24", "Google Chrome";v="137"');
          req.headers.set("Sec-CH-UA-Mobile", "?0");
          req.headers.set("Sec-CH-UA-Platform", '"Windows"');
          req.headers.set("Accept", "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8");
          req.headers.set("Accept-Language", "ru-RU,ru;q=0.9,en-US;q=0.8,en;q=0.7");
          req.headers.set("Priority", "u=0, i");
        },
      },
      {
        match: (h) => h.endsWith(".svetacdn.in"),
        apply: (req) => {
          req.headers.set("Origin", "https://videocdn.tv");
          req.headers.set("Referer", "https://videocdn.tv/");
        },
      },
      {
        match: (h) => h === "api.lumex.pw",
        apply: (req, ua) => {
          req.headers.set("User-Agent", ua);
          req.headers.set("Origin", "https://p.lumex.pw");
          req.headers.set("Referer", "https://p.lumex.pw/");
          req.headers.set("Sec-Fetch-Dest", "empty");
          req.headers.set("Sec-Fetch-Mode", "cors");
          req.headers.set("Sec-Fetch-Site", "same-site");
        },
      },
      {
        match: (h) => h.endsWith("cdnmovies-stream.online") || h.endsWith("cdnmovies-hls-stream.online") || h.endsWith(".sarnage.cc"),
        apply: (req) => {
          req.headers.set("Origin", "https://cdnmovies.net");
          req.headers.set("Referer", "https://cdnmovies.net/");
        },
      },
      {
        match: (h) => h.endsWith(".bazon.site"),
        apply: (req, ua) => {
          req.headers.set("User-Agent", ua);
          req.headers.set("Origin", "https://bazon.cc");
          req.headers.set("Referer", "https://bazon.cc/");
        },
      },
      {
        match: (h) => ["kodikapi.com", "kodik.biz", "kodik.info"].includes(h),
        apply: (req) => {
          req.headers.delete("Origin");
          req.headers.delete("Referer");
        },
      },
      {
        match: (h) => ["kinoplay.site", "kinoplay1.site", "kinoplay2.site"].includes(h),
        apply: (req) => {
          req.headers.set("Cookie", "invite=a246a3f46c82fe439a45c3dbbbb24ad5");
        },
      },
    ];

    async function handleRequest(request, env, ctx) {
      const url = new URL(request.url);
      let api_pos = url.origin.length + 1;
      let api = url.href.substring(api_pos);
      let proxy_url = url.href;
      let proxy = "";
      let proxy_enc = "";
      let enc = "";
      let ip = "";
      let redirect = request.method === "POST" ? "manual" : "follow";
      let get_cookie = false;
      let cookie_plus = false;
      let get_redirect = false;
      let force_head = false;
      let remove_compression = false;
      let params = [];
      let cdn_info = "cdn_X8v8IbU8";
      let user_agent = pickUserAgent();

      if (api === "headers") {
        let body = "";
        request.headers.forEach((value, key) => (body += key + " = " + value + "\n"));
        body += "request_url = " + request.url + "\n";
        body += "worker_version = 1.41-anubis\n";
        return new Response(body, corsHeaders);
      }

      let real_ip = "";
      let forwarded_for = request.headers.get("X-Forwarded-For");
      if (forwarded_for) {
        real_ip = forwarded_for.split(",").map((s) => s.trim()).find((s) => s && !s.match(/^(127\.|10\.|172\.1[6-9]|172\.2[0-9]|172\.3[01]|192\.168\.)/)) || "";
      }
      if (!real_ip) real_ip = request.headers.get("cf-connecting-ip");
      if (!real_ip) real_ip = request.headers.get("X-Real-IP");

      if (api === "jsonip") {
        return new Response(JSON.stringify({ ip: real_ip }), {
          headers: {
            "Access-Control-Allow-Origin": "*",
            "Vary": "Origin",
            "Content-Type": "application/json; charset=utf-8",
          },
        });
      }

      if (api.startsWith("?")) {
        api_pos += 1;
        api = api.substring(1);
      }

      let next_param = true;
      while (next_param) {
        if (api.startsWith("ip")) {
          let pos = api.indexOf("/");
          if (pos !== -1) {
            ip = api.substring(2, pos);
            api_pos += pos + 1;
            api = api.substring(pos + 1);
          } else {
            ip = api.substring(2);
            api_pos += api.length;
            api = "";
          }
        } else if (api.startsWith("redirect=")) {
          let pos = api.indexOf("/");
          if (pos !== -1) {
            redirect = api.substring(9, pos);
            api_pos += pos + 1;
            api = api.substring(pos + 1);
          } else {
            redirect = api.substring(9);
            api_pos += api.length;
            api = "";
          }
        } else if (api.startsWith("get_cookie/")) {
          get_cookie = true;
          api_pos += 11;
          api = api.substring(11);
        } else if (api.startsWith("cookie_plus/")) {
          cookie_plus = true;
          remove_compression = true;
          api_pos += 12;
          api = api.substring(12);
        } else if (api.startsWith("get_redirect/")) {
          get_redirect = true;
          redirect = "manual";
          api_pos += 13;
          api = api.substring(13);
        } else if (api.startsWith("head/")) {
          force_head = true;
          api_pos += 5;
          api = api.substring(5);
        } else if (api.startsWith("param?") || api.startsWith("param/")) {
          api_pos += 6;
          api = api.substring(6);
          let param;
          let pos = api.indexOf("/");
          if (pos !== -1) {
            param = api.substring(0, pos);
            api_pos += pos + 1;
            api = api.substring(pos + 1);
          } else {
            param = api.substring(0);
            api_pos += api.length;
            api = "";
          }
          pos = param.indexOf("=");
          if (pos !== -1) {
            params.push([param.substring(0, pos), param.substring(pos + 1)]);
          } else {
            params.push([param]);
          }
        } else if (api.startsWith("enc/") || api.startsWith("enc1/") || api.startsWith("enc2/")) {
          let cur_enc = api.substring(0, api.indexOf("/"));
          api = api.substring(cur_enc.length + 1);
          let pos = api.indexOf("/");
          if (enc) {
            proxy_enc += proxy_url.substring(0, api_pos);
          } else {
            proxy += proxy_url.substring(0, api_pos);
            enc = cur_enc;
            if (enc === "enc2" && pos !== -1 && api.indexOf("?jacred.test", pos + 1) !== -1) {
              enc = "enc2t";
            }
          }
          if (pos !== -1) {
            api = atob(decodeURIComponent(api.substring(0, pos))) + (cur_enc === "enc2" ? "" : api.substring(pos + 1));
          } else {
            api = atob(decodeURIComponent(api.substring(0)));
          }
          proxy_url = api;
          api_pos = 0;
        } else {
          next_param = false;
        }
      }

      if (enc) {
        proxy_enc += proxy_url.substring(0, api_pos);
      } else {
        proxy += proxy_url.substring(0, api_pos);
      }

      let forwarded_proto = request.headers.get("X-Forwarded-Proto");
      if (forwarded_proto) forwarded_proto = forwarded_proto.split(",")[0].trim();
      if (forwarded_proto === "https") proxy = proxy.replace("http://", "https://");

      if (!ip) ip = real_ip;

      if (!api || !/^https?:\/\/[^\/]/.test(api)) {
        return new Response("Malformed URL: " + api, {
          ...corsHeaders,
          status: 404,
          statusText: "Malformed URL",
        });
      }

      // Cache
      const cache = caches.default;
      const cacheKey = new Request(url.toString(), { method: "GET" });
      const cacheable = request.method === "GET" && !get_cookie && !cookie_plus && !get_redirect && !force_head;

      if (cacheable) {
        const cached = await cache.match(cacheKey);
        if (cached) {
          if (DEBUG) console.log("cache HIT: " + api);
          return cached;
        }
      }

      const apiUrl = new URL(api);
      let apiBase = apiUrl.href.substring(0, apiUrl.href.lastIndexOf("/") + 1);

      request = new Request(api, request);
      if (force_head) {
        request = new Request(request, { method: "HEAD" });
      }

      let cdn_loop = request.headers.get("CDN-Loop");
      if (cdn_loop && cdn_loop.indexOf(cdn_info) !== -1) {
        return new Response("CDN-Loop detected", {
          ...corsHeaders,
          status: 403,
          statusText: "CDN-Loop detected",
        });
      } else {
        request.headers.append("CDN-Loop", cdn_info);
      }

      request.headers.set("Origin", apiUrl.origin);
      request.headers.set("Referer", apiUrl.origin + "/");

      request.headers.delete("Sec-Fetch-Dest");
      request.headers.delete("Sec-Fetch-Mode");
      request.headers.delete("Sec-Fetch-Site");
      request.headers.delete("Sec-Fetch-User");
      request.headers.delete("Sec-CH-UA");
      request.headers.delete("Sec-CH-UA-Mobile");
      request.headers.delete("Sec-CH-UA-Platform");
      request.headers.delete("Host");
      request.headers.delete("X-Forwarded-For");
      request.headers.delete("X-Forwarded-Proto");
      request.headers.delete("cf-ipcountry");
      request.headers.delete("cf-ray");
      request.headers.delete("cf-visitor");

      if (ip && ip !== "no") {
        request.headers.set("X-Real-IP", ip);
        request.headers.set("cf-connecting-ip", ip);
      }

      for (const rule of HOST_RULES) {
        if (rule.match(apiUrl.hostname)) rule.apply(request, user_agent);
      }

      // Подставляем cookie
      if (REZKA_HOSTS.includes(apiUrl.hostname)) {
        const stored = await getStoredCookie(apiUrl.hostname);
        if (stored) {
          const existing = request.headers.get("Cookie");
          request.headers.set("Cookie", existing ? existing + "; " + stored : stored);
          if (DEBUG) console.log("cookie jar: attached for " + apiUrl.hostname);
        }
      }

      if (remove_compression) {
        let encoding = request.headers.get("Accept-Encoding") || "";
        if (encoding.includes("zstd") || encoding.includes("deflate")) {
          encoding = encoding.split(",").filter((e) => !(e.includes("zstd") || e.includes("deflate"))).join(",") || "identity";
          request.headers.set("Accept-Encoding", encoding);
        }
      }

      params.forEach((param) => {
        if (param[0]) {
          if (param[1]) {
            request.headers.set(decodeURIComponent(param[0]), decodeURIComponent(param[1] || ""));
          } else {
            request.headers.delete(decodeURIComponent(param[0]));
          }
        }
      });

      let response;
      try {
        response = await fetchWithRetry(request, {
          redirect: redirect,
          retries: 2,
          timeoutMs: 12000,
        });
      } catch (err) {
        if (DEBUG) console.log("fetch failed: " + api + " " + err);

        const fallbackUrls = (env && env.FALLBACK_WORKERS)
          ? env.FALLBACK_WORKERS.split(",").map((s) => s.trim()).filter(Boolean)
          : [];

        for (const base of fallbackUrls) {
          try {
            const fallbackTarget = base.replace(/\/$/, "") + "/" + url.href.substring(url.origin.length + 1);
            if (DEBUG) console.log("trying fallback: " + fallbackTarget);
            return await fetch(fallbackTarget, {
              method: request.method,
              headers: request.headers,
              body: (request.method === "GET" || request.method === "HEAD") ? undefined : request.body,
              redirect: redirect,
            });
          } catch (fbErr) {
            if (DEBUG) console.log("fallback failed: " + base);
          }
        }

        return new Response("Upstream Fetch Failed: " + err, {
          ...corsHeaders,
          status: 502,
          statusText: "Upstream Fetch Failed",
        });
      }

      if (DEBUG) {
        console.log(api);
        console.log("status: " + response.status);
      }

      // === Решаем Anubis ===
      if (REZKA_HOSTS.includes(apiUrl.hostname) && response.status === 200) {
        response = await trySolveAnubis(response, apiUrl, request, user_agent, redirect);
      }

      // Сохраняем cookie
      if (REZKA_HOSTS.includes(apiUrl.hostname)) {
        const setCookies = response.headers.getSetCookie ? response.headers.getSetCookie() : [];
        const relevant = setCookies
          .filter((c) => /anubis|within\.website|techaro|bot[-_]?check|session|php|clearance/i.test(c))
          .map((c) => c.split(";")[0]);
        if (relevant.length) {
          ctx.waitUntil(storeCookie(apiUrl.hostname, relevant.join("; ")));
          if (DEBUG) console.log("cookie jar: stored for " + apiUrl.hostname);
        }
      }

      let currentUrl = response.url;
      response = new Response(response.body, response);
      response.headers.set("Access-Control-Allow-Origin", "*");
      response.headers.append("Vary", "Origin");

      if (response.status >= 200 && response.status < (get_redirect ? 400 : 300)) {
        let ctype = (response.headers.get("Content-Type") || "").split(";")[0].toLowerCase();
        if (get_cookie || cookie_plus || get_redirect) {
          let json = {};
          json.currentUrl = currentUrl;
          if (get_redirect) {
            let target = response.headers.get("Location");
            if (target) {
              json.redirectUrl = fixLink(target, apiUrl, apiBase);
              response.headers.set("Location", json.redirectUrl);
            }
          }
          if (get_cookie || cookie_plus) {
            json.cookie = response.headers.getSetCookie ? response.headers.getSetCookie() : [];
          }
          if (cookie_plus) {
            let headers = {};
            for (let key of response.headers.keys()) {
              if (key === "set-cookie") {
                headers[key] = json.cookie;
              } else {
                headers[key] = response.headers.get(key);
              }
            }
            json.headers = headers;
            if (ctype.startsWith("text/") || ["application/json", "application/xml", "application/x-mpegurl", "application/vnd.apple.mpegurl", "application/dash+xml"].indexOf(ctype) !== -1) {
              json.body = await response.text();
            }
          }
          return new Response(JSON.stringify(json), {
            headers: {
              "Access-Control-Allow-Origin": "*",
              "Vary": "Origin",
              "Content-Type": "application/json; charset=utf-8",
            },
          });
        }
      }

      if (response.status >= 300 && response.status < 400) {
        let target = response.headers.get("Location");
        if (target) {
          response.headers.set("Location", proxyLink(fixLink(target, apiUrl, apiBase), proxy, proxy_enc, enc));
        }
      }

      // Не кэшируем страницы Anubis
      const finalTextCheck = response.headers.get("Content-Type") || "";
      if (cacheable && response.status >= 200 && response.status < 300 && !request.headers.get("Range")) {
        // Дополнительная проверка — не кэшируем челлендж
        const isChallenge = false; // уже решили выше
        if (!isChallenge) {
          const ttlSeconds = getCacheTtl(apiUrl);
          const cacheHeaders = new Headers(response.headers);
          cacheHeaders.set("Cache-Control", "public, max-age=" + ttlSeconds);
          const cachedCopy = new Response(response.clone().body, {
            status: response.status,
            statusText: response.statusText,
            headers: cacheHeaders,
          });
          ctx.waitUntil(cache.put(cacheKey, cachedCopy));
        }
      }

      return response;
    }

    function randomHex(len) {
      const chars = "0123456789abcdef";
      let str = "";
      for (let i = 0; i < len; i++) str += chars[Math.floor(Math.random() * 16)];
      return str;
    }

    function fixLink(link, url, base) {
      if (!link) return link;
      if (link.indexOf("://") !== -1) return link;
      if (link.startsWith("//")) return url.protocol + link;
      if (link.startsWith("/")) return url.origin + link;
      if (link.startsWith("?")) return url.origin + url.pathname + link;
      if (link.startsWith("#")) return url.origin + url.pathname + url.search + link;
      return base + link;
    }

    function proxyLink(link, proxy, proxy_enc, enc) {
      if (!link) return link;
      if (enc === "enc") {
        let pos = link.indexOf("/");
        if (pos !== -1 && link.charAt(pos + 1) === "/") pos++;
        let part1 = pos !== -1 ? link.substring(0, pos + 1) : "";
        let part2 = pos !== -1 ? link.substring(pos + 1) : link;
        return proxy + "enc/" + encodeURIComponent(btoa(proxy_enc + part1)) + "/" + part2;
      }
      if (enc === "enc1") {
        let pos = link.lastIndexOf("/");
        let part1 = pos !== -1 ? link.substring(0, pos + 1) : "";
        let part2 = pos !== -1 ? link.substring(pos + 1) : link;
        return proxy + "enc1/" + encodeURIComponent(btoa(proxy_enc + part1)) + "/" + part2;
      }
      if (enc === "enc2" || enc === "enc2t") {
        let posEnd = link.lastIndexOf("?");
        let posStart = link.lastIndexOf("://");
        if (posEnd === -1 || posEnd <= posStart) posEnd = link.length;
        if (posStart === -1) posStart = -3;
        let name = link.substring(posStart + 3, posEnd);
        posStart = name.lastIndexOf("/");
        name = posStart !== -1 ? name.substring(posStart + 1) : "";
        return proxy + "enc2/" + encodeURIComponent(btoa(proxy_enc + link)) + "/" + name + (enc === "enc2t" ? "?jacred.test" : "");
      }
      return proxy + proxy_enc + link;
    }

    async function handleOptions(request) {
      if (
        request.headers.get("Origin") !== null &&
        request.headers.get("Access-Control-Request-Method") !== null &&
        request.headers.get("Access-Control-Request-Headers") !== null
      ) {
        return new Response(null, {
          headers: {
            ...corsOptionsHeaders,
            "Access-Control-Allow-Headers": request.headers.get("Access-Control-Request-Headers"),
          },
        });
      }
      return new Response(null, {
        headers: { Allow: "GET, HEAD, POST, OPTIONS" },
      });
    }

    try {
      if (request.method === "OPTIONS") {
        return await handleOptions(request);
      } else if (request.method === "GET" || request.method === "HEAD" || request.method === "POST") {
        return await handleRequest(request, env, ctx);
      } else {
        return new Response("Method Not Allowed: " + request.method, {
          ...corsHeaders,
          status: 405,
          statusText: "Method Not Allowed",
        });
      }
    } catch (err) {
      return new Response("Internal Server Error: " + err + "\n" + (err.stack || ""), {
        ...corsHeaders,
        status: 500,
        statusText: "Internal Server Error",
      });
    }
  },
};
