'use strict';

/**
 * 作品数据加密与防篡改（AES-256-GCM 认证加密，只用 Node 内置 crypto，零新依赖）。
 *
 * 目的：作品数据文件被改动任何字节（标签、简介、合集成员、外层字段……）时，读取端解密校验必定失败并拒绝加载。
 * 密钥内置在代码里：本软件开源、按约定不防逆向（能改源码重打包的人不在威胁模型内）。
 * 产物仍是 JSON 对象外壳（kind='chaste-workdata-enc'），沿用 .json 文件名，外层可直接被发现逻辑识别；
 * 内层是原 kind='chaste-workdata' 的明文作品数据对象（加密前后结构不变）。
 */

const crypto = require('crypto');

const ENC_KIND = 'chaste-workdata-enc';
const ENC_SCHEMA = 1;
const CIPHER = 'aes-256-gcm';
const KDF_NAME = 'builtin';
const IV_LEN = 12;
const TAG_LEN = 16;
// AAD 绑定格式版本，避免密文被跨用途/跨版本复用。
const AAD = Buffer.from('chaste-workdata:v1', 'utf8');

let cachedKey = null;
/** 内置密钥材料：固定口令 + 固定盐经 scrypt 派生 32 字节 AES 密钥（首次使用时算一次并缓存）。 */
function key() {
  if (!cachedKey) {
    cachedKey = crypto.scryptSync('IceDay/chaste-workdata/v1/integrity-key', 'chaste-workdata-salt-v1', 32, { N: 16384, r: 8, p: 1 });
  }
  return cachedKey;
}

/** 把明文作品数据对象加密成可保存的 JSON 外壳对象（每次随机 IV）。 */
function encodeWorkPackage(pkg) {
  if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg)) throw new Error('作品数据内容无效');
  const iv = crypto.randomBytes(IV_LEN);
  const cipher = crypto.createCipheriv(CIPHER, key(), iv, { authTagLength: TAG_LEN });
  cipher.setAAD(AAD);
  const plain = Buffer.from(JSON.stringify(pkg), 'utf8');
  const enc = Buffer.concat([cipher.update(plain), cipher.final()]);
  return {
    kind: ENC_KIND,
    schema: ENC_SCHEMA,
    cipher: CIPHER,
    kdf: KDF_NAME,
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    data: enc.toString('base64')
  };
}

/** 是否是加密作品数据的外层对象（只看 kind，是否合法由 decodeWorkPackage 判定）。 */
function isEncryptedWorkPackage(obj) {
  return !!(obj && typeof obj === 'object' && !Array.isArray(obj) && obj.kind === ENC_KIND);
}

/** 解密并校验加密作品数据外层对象，返回内层明文对象；格式不符或认证失败时抛错。 */
function decodeWorkPackage(obj) {
  if (!isEncryptedWorkPackage(obj)) throw new Error('不是加密的作品数据包');
  if (obj.schema !== ENC_SCHEMA || obj.cipher !== CIPHER || obj.kdf !== KDF_NAME) throw new Error('不支持的加密格式');
  let iv, tag, data;
  try {
    iv = Buffer.from(String(obj.iv || ''), 'base64');
    tag = Buffer.from(String(obj.tag || ''), 'base64');
    data = Buffer.from(String(obj.data || ''), 'base64');
  } catch (_) { throw new Error('密文格式损坏'); }
  if (iv.length !== IV_LEN || tag.length !== TAG_LEN || !data.length) throw new Error('密文格式损坏');
  let plain;
  try {
    const dec = crypto.createDecipheriv(CIPHER, key(), iv, { authTagLength: TAG_LEN });
    dec.setAAD(AAD);
    dec.setAuthTag(tag);
    plain = Buffer.concat([dec.update(data), dec.final()]).toString('utf8');
  } catch (_) {
    throw new Error('校验失败（文件可能被篡改或损坏）');
  }
  try { return JSON.parse(plain); }
  catch (_) { throw new Error('解密内容不是合法 JSON'); }
}

module.exports = { ENC_KIND, ENC_SCHEMA, encodeWorkPackage, decodeWorkPackage, isEncryptedWorkPackage };
