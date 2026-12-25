# -*- coding: utf-8 -*-
"""按禁漫号抓取作品元数据，供 IceDay 的 fetchOnline 兜底。

两种用法：
  python jmcomic_fetch.py <禁漫号> [<禁漫号> ...]   一次性抓，每行一个 JSON
  python jmcomic_fetch.py --serve                    常驻：stdin 逐行收请求，stdout 逐行回结果

常驻模式是给批量抓取用的：探测域名、登录禁漫只做一次，之后每部只发一个 API 请求。
每部单起进程时，光「重新探测域名 + 重新登录」就要 5~10 秒，几百部全是白花的开销，
而且反复登录容易被站点当成异常账号。

serve 协议（一行一个 JSON）：
  收  {"cmd":"fetch","seq":1,"code":"123456"}
  回  {"seq":1,"code":"123456","title":...}           成功
      {"seq":1,"code":"123456","error":"..."}          失败（含 not_found / 登录失效）
  收  {"cmd":"discard","seq":1}                        丢弃尚未开始的请求（直连已成功，不必再抓）
  回  {"seq":1,"skipped":true}
  收  {"cmd":"quit"}
  启动完成先回一轮 {"event":"ready","ok":true,"loggedIn":true,...}
  登录失败回 {"event":"ready","ok":false,"login":true,"error":"..."} 并退出。
"""
import os
import re
import sys
import json
import time
import queue
import threading
import urllib.request
import concurrent.futures

# Windows 下 Python 的管道默认走 locale 编码（cp936）：中文标题按 GBK 写给 Node，
# Node 按 UTF-8 解就是乱码。协议两端一律显式 UTF-8。
try:
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    sys.stdin.reconfigure(encoding='utf-8', errors='replace')
except Exception:  # noqa: BLE001
    pass


class LoginError(Exception):
    """配置了账号却登录不上：账号/密码/封禁问题，与站点地址、网络无关。"""


def _ping(host, timeout=3.5):
    """探测一个 API 域名是否可达。返回 (host, 耗时)；任何 HTTP 响应（含 401/403）都算通。"""
    t0 = time.time()
    try:
        req = urllib.request.Request('https://%s/' % host, headers={'User-Agent': 'Mozilla/5.0'})
        with urllib.request.urlopen(req, timeout=timeout):
            return host, time.time() - t0
    except urllib.error.HTTPError:
        return host, time.time() - t0
    except Exception:  # noqa: BLE001
        return host, None


def _probe(hosts):
    """并发探测一组域名，按「可达 + 快」排序返回；全不可达返回空列表。"""
    if not hosts:
        return []
    with concurrent.futures.ThreadPoolExecutor(max_workers=min(6, len(hosts))) as ex:
        results = list(ex.map(_ping, hosts))
    return [h for h, cost in sorted([r for r in results if r[1] is not None], key=lambda r: r[1])]


def _fast_domains(client):
    """用探测结果重排客户端域名，避免在失效域名上长时间空等。"""
    try:
        hosts = list(client.get_domain_list())
    except Exception:  # noqa: BLE001
        return
    alive = _probe(hosts)
    if alive:
        try:
            client.set_domain_list(alive)
        except Exception:  # noqa: BLE001
            pass


def _str_list(v):
    out = []
    for x in (v or []):
        s = getattr(x, 'title', None) if not isinstance(x, str) else x
        if s is None:
            s = str(x)
        if s:
            out.append(s)
    return out


def _credentials():
    """从环境变量取禁漫账号（不走命令行参数：密码会出现在进程列表里）。"""
    u = (os.environ.get('ICEDAY_JM_USER') or '').strip()
    p = os.environ.get('ICEDAY_JM_PASS') or ''
    return (u, p) if (u and p) else ('', '')


def _login(opt, user, pwd):
    """登录并把登录态写回 option（cookies / user_id）。

    登录后站点会返回未登录时看不到的标签、人物、原作等字段；
    配置了账号就以登录为前提，登录失败直接报错，不悄悄降级成匿名抓 —— 那样用户会拿到
    一份「看起来成功、实际缺字段」的数据，比明确失败更难发现。
    """
    opt.auth = {'username': user, 'password': pwd}
    # 登录只试一次：三个域名 × 3 次重试会让「密码错」这种一秒钟能判定的错误拖到半分钟。
    prev = opt.client.get('retry_times')
    try:
        opt.client['retry_times'] = 1
    except Exception:  # noqa: BLE001
        prev = None
    try:
        opt.login_with_option_auth(force=True)
    finally:
        if prev is not None:
            try:
                opt.client['retry_times'] = prev
            except Exception:  # noqa: BLE001
                pass
    return dict((opt.auth or {}).get('cookies') or {})


def _apply_login_cookies(opt, cookies):
    """把登录后的 cookies 写进主客户端配置（jmcomic 建 client 时会合并 auth.cookies，
    这里再显式写一次，避免域名重排/重建客户端时丢失登录态）。"""
    if not cookies:
        return
    try:
        opt.client['postman']['meta_data']['cookies'] = cookies
    except Exception:  # noqa: BLE001
        pass


def _setup():
    """建好 option 与（已登录的）client，返回 (client, cookies, user)。

    一次性抓取和常驻模式共用：这一步里的域名探测与登录是整条链路最贵的部分，
    常驻模式只做一次，所以单独拎出来。
    """
    from jmcomic import JmOption, JmModuleConfig
    # 先用内置域名列表探一遍，挑可达最快的写进配置，并关掉 jmcomic 的「自动换域名」：
    # 它换来的列表里常有已失效的地址，一请求就空等十几秒，比自己探一遍更慢。
    # 万一内置域名全挂了（列表过期），就不关自动更新，仍由 jmcomic 去域名服务器取。
    alive = _probe(list(getattr(JmModuleConfig, 'DOMAIN_API_LIST', []) or []))
    opt = JmOption.default()
    # 默认 retry_times=5：域名失效时会在坏域名上反复重试，单次抓取能拖到一分多钟。
    # 再给每个请求加 10 秒硬超时（默认 curl 要空等 30 秒以上）：坏域名 10 秒就换下一个，
    # 配合上面的域名探测，整次抓取稳定在 6~8 秒。
    try:
        opt.client['retry_times'] = 3
        opt.client['postman']['meta_data']['timeout'] = 10
        if alive:
            JmModuleConfig.FLAG_API_CLIENT_AUTO_UPDATE_DOMAIN = False
            opt.client['domain'] = alive
    except Exception:  # noqa: BLE001
        pass
    # 登录必须在建主客户端之前：登录态要写进 option.auth，建客户端时才会合并进请求头。
    user, pwd = _credentials()
    cookies = {}
    if user and pwd:
        try:
            cookies = _login(opt, user, pwd)
            _apply_login_cookies(opt, cookies)
        except Exception as e:  # noqa: BLE001
            raise LoginError(str(e) or '登录失败')
    client = opt.build_jm_client()
    if alive:
        _fast_domains(client)
    return client, cookies, user


def _uniq(seq):
    out, seen = [], set()
    for x in seq:
        s = str(x if x is not None else '').strip()
        if s and s not in seen:
            seen.add(s)
            out.append(s)
    return out


def _album_result(a):
    return {
        "code": str(a.id),
        "title": a.title or "",
        "description": a.description or "",
        "tags": _str_list(a.tags),
        "authors": _str_list(a.authors),
        "characters": _str_list(a.actors),
        "works": _str_list(a.works),
        "publishDate": getattr(a, 'pub_date', '') or '',
    }


def _chapter_title_info(label, sort):
    """分集命名唯一口径（与 src/metadata.js chapterTitleInfo 一致）：
    只有话序、没有独立分集名的标签（1 - 原标题 / 第1話 1 - 原标题 / 第1話 - 原标题）
    统一为「原标题（第N話）」；带独立分集名的（第2話 Part 2 等）返回 None 走旧格式。"""
    t = re.sub(r"\s+", " ", str(label or "")).strip()
    if not t:
        return None
    m = re.match(r"^第\s*(\d+)\s*[話话章回卷]\s*(?:(\d+(?:\s*[-~～]\s*\d+)?)\s*)?[-–—]\s*(.+)$", t)
    if m:
        no, base = m.group(1), m.group(3)
    else:
        m = re.match(r"^(\d+)(?:\s*[-~～]\s*\d+)?\s+[-–—]\s*(.+)$", t)
        if not m:
            return None
        no, base = m.group(1), m.group(2)
    s = str(sort or "").strip()
    if s.isdigit() and s != "0":
        no = s
    no = no.lstrip("0") or ""
    if not no:
        return None
    marker = f"第{no}話"
    base = re.sub(r"\s+" + re.escape(marker) + r"$", "", base.strip()).strip()
    return marker, base


def _chapter_result(client, code, series_id, album_stub):
    """分集：章节名取章节实体（/chapter），作者/人物/原作/简介/合集名取所属合集。

    合集页只显示合集名，分集自己的正确名字只在章节页/章节实体上；
    禁漫号保持分集号，另给 albumId / albumTitle / chapterSort 供归组与判重。
    """
    photo = None
    try:
        photo = client.get_photo_detail(code, fetch_album=False, fetch_scramble_id=False)
    except Exception:  # noqa: BLE001
        photo = None
    album = None
    if photo is not None:
        album = getattr(photo, 'from_album', None)
    if album is None:
        try:
            album = client.get_album_detail(series_id, allow_redirect=False)
        except Exception:  # noqa: BLE001
            album = None
    if album is None:
        album = album_stub
    title, sort, photo_tags = "", "", []
    if photo is not None:
        title = str(getattr(photo, 'name', '') or '').strip()
        sort = str(getattr(photo, 'sort', '') or '')
        try:
            photo_tags = _str_list(photo.tags)
        except Exception:  # noqa: BLE001
            photo_tags = []
    album_title = str(getattr(album, 'title', '') or '').strip()
    # 只有话序的分集：显示「原标题（第N話）」，另给 chapterMarker/chapterBaseTitle 供目录命名。
    info = _chapter_title_info(title, sort) if title else None
    chapter_marker, chapter_base = "", ""
    if info:
        chapter_marker, base = info
        chapter_base = base or album_title
        full_title = f"{chapter_base}（{chapter_marker}）" if chapter_base else chapter_marker
    else:
        # 带独立分集名的分集保持旧格式：站点自己的名字（缺话序才补）+ 合集名归属。
        label = title or album_title
        if title and not re.match(r'^第\s*\d+\s*[話话章回卷]', title):
            n = str(sort or '').strip()
            if n and n != '0':
                label = f"第{n}話 {title}"
        if label and album_title and label != album_title and album_title not in label:
            full_title = f"{label} - {album_title}"
        else:
            full_title = label or album_title
    return {
        "code": code,
        "title": full_title,
        "description": getattr(album, 'description', '') or "",
        "tags": _uniq(photo_tags + _str_list(getattr(album, 'tags', []))),
        "authors": _str_list(getattr(album, 'authors', [])),
        "characters": _str_list(getattr(album, 'actors', [])),
        "works": _str_list(getattr(album, 'works', [])),
        "publishDate": getattr(album, 'pub_date', '') or '',
        "isChapter": True,
        "albumId": series_id,
        "albumTitle": album_title,
        "chapterSort": sort,
        "chapterMarker": chapter_marker,
        "chapterBaseTitle": chapter_base,
    }


def fetch_one(client, code):
    code_s = str(code)
    try:
        # 先不自动重定向：分集号请求合集接口时会带出 series_id（所属合集号），据此判分集。
        probe = client.get_album_detail(code_s, allow_redirect=False)
        if probe is None:
            return {"code": code_s, "error": "not_found"}
        series_id = str(getattr(probe, 'series_id', '0') or '0')
        own_id = str(getattr(probe, 'album_id', '') or '')
        if series_id not in ('0', '', code_s) and series_id != own_id:
            return _chapter_result(client, code_s, series_id, probe)
        # 普通合集 / 单本：沿用原行为（allow_redirect 让站点把旧号导到新号）。
        a = client.get_album_detail(code_s)
        if a is None:
            return {"code": code_s, "error": "not_found"}
        return _album_result(a)
    except Exception as e:  # noqa: BLE001
        return {"code": code_s, "error": str(e) or "jmcomic fetch failed"}


def _emit(proto, obj):
    proto.write(json.dumps(obj, ensure_ascii=False) + '\n')
    proto.flush()


def serve():
    """常驻模式：一个进程、一次登录，按 JSON 行服务到 stdin 关闭。"""
    proto = sys.stdout
    # jmcomic 的日志/警告可能写到 stdout，会污染协议流：进程内把 stdout 接到空设备，
    # 只让 proto（原始 stdout）输出 JSON 行。
    try:
        sys.stdout = open(os.devnull, 'w', encoding='utf-8')
    except Exception:  # noqa: BLE001
        pass

    def emit(obj):
        try:
            _emit(proto, obj)
        except Exception:  # noqa: BLE001
            pass

    try:
        client, cookies, user = _setup()
    except LoginError as e:
        emit({"event": "ready", "ok": False, "login": True, "error": str(e) or "登录失败"})
        return 2
    except Exception as e:  # noqa: BLE001
        emit({"event": "ready", "ok": False, "login": False, "error": "jmcomic 不可用：%s" % e})
        return 1

    emit({"event": "ready", "ok": True, "loggedIn": bool(cookies), "user": user})

    tasks = queue.Queue()
    discarded = set()
    lock = threading.Lock()

    def reader():
        for line in sys.stdin:
            line = line.strip()
            if not line:
                continue
            try:
                msg = json.loads(line)
            except ValueError:
                continue
            cmd = msg.get('cmd')
            if cmd == 'quit':
                tasks.put(None)
                return
            if cmd == 'discard':
                # 直连已经拿到数据：把还在排队、没开始抓的那个请求标记掉，
                # 不用为空抓一部作品去消耗一次站点请求。
                try:
                    with lock:
                        discarded.add(int(msg.get('seq') or 0))
                except (TypeError, ValueError):
                    pass
                continue
            tasks.put(msg)

    threading.Thread(target=reader, daemon=True).start()

    while True:
        msg = tasks.get()
        if msg is None:
            return 0
        try:
            seq = int(msg.get('seq') or 0)
        except (TypeError, ValueError):
            seq = 0
        if seq:
            with lock:
                if seq in discarded:
                    discarded.discard(seq)
                    emit({"seq": seq, "skipped": True})
                    continue
        code = str(msg.get('code') or '').strip()
        if not code:
            emit({"seq": seq, "error": "no code"})
            continue
        item = fetch_one(client, code)
        item['seq'] = seq
        if cookies:
            item['loggedIn'] = True
        emit(item)


def main():
    argv = [c for c in sys.argv[1:] if c and c.strip()]
    login_test = '--login-test' in argv
    serve_mode = '--serve' in argv
    if serve_mode:
        return serve()
    codes = [c for c in argv if not c.startswith('--')]
    if not codes and not login_test:
        print(json.dumps({"error": "no code"}, ensure_ascii=False))
        return 1
    user, pwd = _credentials()
    if login_test and not (user and pwd):
        print(json.dumps({"ok": False, "loginError": "未填写禁漫账号或密码"}, ensure_ascii=False))
        return 2
    try:
        client, cookies, user = _setup()
    except LoginError as e:
        msg = str(e) or '登录失败'
        out = {"ok": False, "loginError": msg} if login_test else {"error": "登录失败：" + msg, "loginError": msg}
        print(json.dumps(out, ensure_ascii=False))
        return 2
    except Exception as e:  # noqa: BLE001
        if login_test:
            print(json.dumps({"ok": False, "loginError": "jmcomic 不可用：%s" % e}, ensure_ascii=False))
            return 1
        for c in codes:
            print(json.dumps({"code": str(c), "error": "jmcomic unavailable: %s" % e}, ensure_ascii=False))
        return 1
    if login_test:
        print(json.dumps({"ok": True, "loggedIn": bool(cookies), "user": user}, ensure_ascii=False))
        return 0
    for c in codes:
        item = fetch_one(client, c)
        if cookies:
            item['loggedIn'] = True
        print(json.dumps(item, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
