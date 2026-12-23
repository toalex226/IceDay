/* IceDay 后端 · plugin-disclaimer.js
 * 联网抓取插件（JMComic-Tag-Skill / Ehentai-Tag）的三语免责声明唯一来源、版本与同意记录。
 * 同意记录单独存 data/plugin-consent.json（按插件 id 记 { version, lang, acceptedAt }），
 * 不改 plugin-state.json 的布尔结构；卸载插件会清除对应记录，重新下载/加载需再次确认。
 */
'use strict';

const fs = require('fs');
const path = require('path');

const CONSENT_FILE = path.join(__dirname, '..', 'data', 'plugin-consent.json');
const DISCLAIMER_VERSION = 1;
const PLUGIN_IDS = ['JMComic-Tag-Skill', 'Ehentai-Tag'];

const ZH_BODY = [
  '一、成年与合法使用',
  '本插件仅限年满 18 周岁、且依所在地法律有权访问相关内容的成年人使用。软件无法核验实际年龄，请自行遵守；请勿向未成年人提供或展示。',
  '部分地区（包括中国大陆）对色情或低俗内容、未经授权内容及相关网站有严格限制。若你所在地法律禁止访问、抓取、保存或传播相关内容，请勿下载、加载或使用本插件。',
  '二、权利归属与非商业',
  '所有作品的著作权及相关权利归原作者及权利人所有。本项目不内置、不提供、不推荐任何作品、种子、磁力链接、网盘分享或外部资源站，与任何第三方内容分发无隶属、合作或配套关系。',
  '本项目免费、无广告、非商业，但非商业不构成违法阻却事由。权利人如认为权益受损，可通过公开渠道联系。',
  '三、爬虫插件与第三方站点风险',
  '本插件会以你的设备和网络直接请求第三方站点并抓取公开元数据。这可能违反站点条款，导致验证码、限流、IP 或账号被封，抓取结果也可能错误或缺失。',
  '使用本插件须遵守站点规则与法律，不得滥用、绕过访问控制或再分发抓取数据。你提交的账号密码与登录 Cookie 可能以明文保存在本机，请妥善保管并自行承担账号风险。',
  '四、网络安全',
  '使用本插件联网时，会向所访问的第三方站点及你配置的代理暴露 IP 地址、Cookie、设备与网络环境信息。第三方站点、代理或网络环境可能存在信息泄露、流量劫持或恶意内容等不可控风险，本项目无法保证其安全性。',
  '请仅在可信网络环境中使用，并自行评估相关风险。',
  '五、隐私',
  '本项目不收集账号、手机号、位置信息或通讯录，无云同步，也不使用第三方统计。书库、阅读记录、设置以及上述账号密码和登录态仅保存在本机。',
  '六、责任与确认',
  '点击「确认」即表示你已阅读、理解并同意上述全部内容，自愿承担因访问、抓取、保存或传播内容以及账号、网络风险产生的一切后果。发布者仅对自身行为负责。',
  '本说明不构成法律意见，也不排除或限制依法不得排除的责任。'
].join('\n\n');

const JA_BODY = [
  '一、成年者限定および適法な利用',
  '本プラグインは、18 歳以上であり、かつ居住地域の法令に基づき該当コンテンツへアクセスする権利を有する成年者のみを対象とします。年齢を技術的に確認できないため、ご自身で法令を遵守してください。未成年者への提供・提示は行わないでください。',
  '一部の地域（中国本土を含む）では、成人向け・低俗コンテンツ、無許諾コンテンツおよび関連サイトに対して厳しい制限があります。所在地の法令がアクセス・取得・保存・伝播を禁止している場合、本プラグインをダウンロード・有効化・使用しないでください。',
  '二、権利帰属および非営利',
  'すべての作品の著作権および関連する権利は、原作者および権利者に帰属します。本プロジェクトは作品、torrent、マグネットリンク、クラウド共有、外部配布サイトを同梱・提供・推奨せず、いかなる第三者のコンテンツ配布とも隷属・提携・連携関係にありません。',
  '本プロジェクトは無償・広告なし・非営利ですが、非営利であることは違法性を阻却する事由ではありません。権利を侵害されていると考える権利者は、公開窓口よりご連絡ください。',
  '三、クローラープラグインおよび第三者サイトのリスク',
  '本プラグインは、利用者の端末とネットワークから第三者サイトへ直接アクセスし、公開メタデータを取得します。サイト規約に違反する可能性があり、CAPTCHA、レート制限、IP アドレスやアカウントの停止を招くおそれがあります。取得結果が誤っていたり欠けていたりする場合もあります。',
  '利用にあたってはサイトの規則と法令を遵守し、乱用、アクセス制御の回避、取得データの再配布を行わないでください。入力したアカウントのパスワードおよびログイン Cookie は端末内に平文で保存される場合があります。適切に管理し、アカウントに関するリスクはご自身で負担してください。',
  '四、ネットワークセキュリティ',
  '本プラグインの利用時、アクセス先の第三者サイトおよび設定したプロキシに対して、IP アドレス、Cookie、端末・ネットワーク情報が開示されます。第三者サイト、プロキシまたはネットワーク環境には、情報漏えい、通信の乗っ取り、悪意あるコンテンツなどの管理不能なリスクが存在し、本プロジェクトはその安全性を保証できません。',
  '信頼できるネットワーク環境でのみ使用し、リスクをご自身で評価してください。',
  '五、プライバシー',
  '本プロジェクトはアカウント、電話番号、位置情報、連絡先を収集せず、クラウド同期や第三者による解析も行いません。書庫、閲覧履歴、設定、および上記のアカウントのパスワードとログイン状態は端末内にのみ保存されます。',
  '六、責任および確認',
  '「確認」をクリックした時点で、あなたは上記すべての内容を読み、理解し、同意したものとみなされ、コンテンツへのアクセス・取得・保存・伝播、およびアカウントやネットワークのリスクから生じる一切の結果を自ら負担するものとします。公開者は自らの行為についてのみ責任を負います。',
  '本説明は法的助言ではなく、適用法令により排除または制限できない責任を排除・制限するものではありません。'
].join('\n\n');

const EN_BODY = [
  '1. Adults Only and Lawful Use',
  'This plugin is intended solely for adults aged 18 or over who are legally permitted to access such material under the laws of their jurisdiction. Age cannot be verified technically; please comply on your own behalf. Do not provide or display such content to minors.',
  'Some jurisdictions (including mainland China) impose strict restrictions on adult or obscene material, unauthorized content, and related websites. If the laws where you are located prohibit accessing, scraping, storing, or distributing such content, do not download, enable, or use this plugin.',
  '2. Rights Ownership and Non-Commercial Use',
  'All copyright and related rights in any works remain with their respective authors and rightsholders. This project bundles, provides, and recommends no works, torrents, magnet links, cloud-share links, or external resource sites, and has no affiliation, partnership, or endorsement relationship with any third-party content distribution.',
  'This project is free, ad-free, and non-commercial, but the absence of profit is not a defense to illegality. Rightsholders who believe their rights are infringed may contact the project via its public channels.',
  '3. Crawler Plugin and Third-Party Site Risks',
  'This plugin uses your device and network to request third-party sites directly and retrieve public metadata. This may violate site terms of service and lead to CAPTCHAs, rate limiting, or IP or account bans; results may also be incorrect or incomplete.',
  'You must comply with site rules and applicable law, and must not abuse the plugin, bypass access controls, or redistribute scraped data. Account passwords and login cookies you provide may be stored in plain text on this device; keep them secure and bear any account risks yourself.',
  '4. Network Security',
  'When the plugin goes online, your IP address, cookies, device, and network information are exposed to the third-party sites you access and any proxy you configure. Third-party sites, proxies, or network environments may involve uncontrollable risks such as data leakage, traffic hijacking, or malicious content; this project cannot guarantee their security.',
  'Use the plugin only on trusted networks and assess the risks yourself.',
  '5. Privacy',
  'This project does not collect account details, phone numbers, location data, or contact lists; there is no cloud sync and no third-party analytics. Library, reading history, settings, and the account passwords and login state mentioned above are stored on this device only.',
  '6. Responsibility and Confirmation',
  'By clicking "Confirm", you acknowledge that you have read, understood, and agreed to all of the above, and you voluntarily accept all consequences arising from accessing, scraping, storing, or distributing content and from account and network risks. The publisher is responsible only for its own conduct.',
  'This notice is not legal advice and does not exclude or limit any liability that cannot be excluded or limited under applicable law.'
].join('\n\n');

const LANGUAGES = [
  { code: 'zh', label: '中文', title: '使用者须知与免责说明', body: ZH_BODY },
  { code: 'ja', label: '日本語', title: '利用者へのご案内および免責事項', body: JA_BODY },
  { code: 'en', label: 'English', title: 'User Notice & Disclaimer', body: EN_BODY }
];

/** 将外部传入的插件标识规范成标准 id（大小写不敏感）；不是受管插件返回 ''。 */
function canonical(id) {
  const raw = String(id || '').trim().toLowerCase();
  if (!raw) return '';
  return PLUGIN_IDS.find(x => x.toLowerCase() === raw) || '';
}

/** 该插件是否属于「下载/加载前必须确认免责声明」的联网抓取插件。 */
function requires(id) {
  return !!canonical(id);
}

function readAll() {
  try {
    const j = JSON.parse(fs.readFileSync(CONSENT_FILE, 'utf8'));
    return j && typeof j === 'object' && !Array.isArray(j) ? j : {};
  } catch (_) { return {}; }
}

function writeAll(all) {
  fs.mkdirSync(path.dirname(CONSENT_FILE), { recursive: true });
  fs.writeFileSync(CONSENT_FILE, JSON.stringify(all, null, 2));
}

/** 读取指定插件的同意记录（不判断版本）；没有或不合法返回 null。 */
function getConsent(id) {
  const key = canonical(id);
  if (!key) return null;
  const rec = readAll()[key];
  return rec && typeof rec === 'object' ? rec : null;
}

/** 是否已按当前免责声明版本确认；版本升级后旧记录视为未确认。 */
function hasConsent(id) {
  const rec = getConsent(id);
  return !!(rec && Number(rec.version) === DISCLAIMER_VERSION);
}

/** 记录确认：校验插件与语言白名单后写入 data/plugin-consent.json，返回新记录。 */
function recordConsent(id, lang) {
  const key = canonical(id);
  if (!key) {
    const err = new Error('该插件无需确认免责声明');
    err.status = 400;
    throw err;
  }
  const code = String(lang || '').trim().toLowerCase();
  if (!LANGUAGES.some(l => l.code === code)) {
    const err = new Error('免责声明语言不合法');
    err.status = 400;
    throw err;
  }
  const all = readAll();
  const rec = { version: DISCLAIMER_VERSION, lang: code, acceptedAt: new Date().toISOString() };
  all[key] = rec;
  writeAll(all);
  return rec;
}

/** 清除指定插件的同意记录（卸载插件时调用）；返回是否确有记录被移除。 */
function clearConsent(id) {
  const key = canonical(id);
  if (!key) return false;
  const all = readAll();
  if (!(key in all)) return false;
  delete all[key];
  try { writeAll(all); } catch (_) { return false; }
  return true;
}

/** 给前端的完整数据：版本、受管插件 id、三语正文与当前有效同意记录。 */
function payload() {
  const all = readAll();
  const consent = {};
  for (const id of PLUGIN_IDS) {
    const rec = all[id];
    if (rec && typeof rec === 'object' && Number(rec.version) === DISCLAIMER_VERSION) consent[id] = rec;
  }
  return {
    version: DISCLAIMER_VERSION,
    pluginIds: [...PLUGIN_IDS],
    languages: LANGUAGES.map(l => ({ code: l.code, label: l.label, title: l.title, body: l.body })),
    consent
  };
}

module.exports = {
  CONSENT_FILE, DISCLAIMER_VERSION, PLUGIN_IDS, LANGUAGES,
  canonical, requires, getConsent, hasConsent, recordConsent, clearConsent, payload
};
