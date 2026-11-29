import crypto from 'crypto';

const ALGORITHM = 'aes-256-gcm';

// Must be exactly 32 bytes for AES-256
// In production, load this from process.env.ENCRYPTION_KEY
const keyString = process.env.ENCRYPTION_KEY || 'default-secret-key-must-be-32-bt';
const MASTER_KEY = Buffer.from(keyString.padEnd(32, '0').substring(0, 32), 'utf-8');

export function encryptSecret(plainText: string) {
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv(ALGORITHM, MASTER_KEY, iv);
  
  let encrypted = cipher.update(plainText, 'utf8', 'hex');
  encrypted += cipher.final('hex');
  
  const authTag = cipher.getAuthTag();
  
  return {
    value: encrypted,
    iv: iv.toString('hex'),
    authTag: authTag.toString('hex')
  };
}

export function decryptSecret(encryptedHex: string, ivHex: string, authTagHex: string) {
  const iv = Buffer.from(ivHex, 'hex');
  const authTag = Buffer.from(authTagHex, 'hex');
  
  const decipher = crypto.createDecipheriv(ALGORITHM, MASTER_KEY, iv);
  decipher.setAuthTag(authTag);
  
  let decrypted = decipher.update(encryptedHex, 'hex', 'utf8');
  decrypted += decipher.final('utf8');
  
  return decrypted;
}
