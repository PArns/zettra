import { describe, expect, it } from 'vitest';
import { classifyMail } from './mail-class.js';

describe('classifyMail', () => {
  it('normal mail stays normal', () => {
    expect(classifyMail({ headers: { 'authentication-results': 'mx.example.org; dkim=pass; spf=pass; dmarc=pass' }, from: 'anna@stadtwerke.de', fromName: 'Anna Schmidt' }).mailClass).toBe('normal');
  });

  it('trusts the mail server, the junk folder and Gmail', () => {
    expect(classifyMail({ headers: { 'x-spam-flag': 'YES' }, from: 'x@y.z' }).mailClass).toBe('spam');
    expect(classifyMail({ headers: { 'x-spam-status': 'No, score=7.3 required=5.0' }, from: 'x@y.z' }).mailClass).toBe('normal');
    expect(classifyMail({ headers: { 'x-spam-status': 'Yes, score=9.1' }, from: 'x@y.z' }).mailClass).toBe('spam');
    expect(classifyMail({ headers: {}, folder: 'INBOX.Junk' }).mailClass).toBe('spam');
    expect(classifyMail({ headers: {}, folder: 'Spam-Verdacht' }).mailClass).toBe('spam');
    expect(classifyMail({ headers: { 'x-ms-exchange-organization-scl': '9' } }).mailClass).toBe('spam');
    expect(classifyMail({ headers: {}, labels: ['SPAM'] }).mailClass).toBe('spam');
  });

  it('catches brand phishing with failed authentication', () => {
    const r = classifyMail({
      headers: { 'authentication-results': 'mx; dkim=fail; spf=softfail; dmarc=fail' },
      from: 'konto@paypal-sicherheit.xyz.ru',
      fromName: 'PayPal Kundenservice',
    });
    expect(r.mailClass).toBe('spam');
    expect(r.reasons.join(' ')).toMatch(/dmarc|display name/);
    // The real PayPal is fine.
    expect(classifyMail({ headers: {}, from: 'service@paypal.de', fromName: 'PayPal' }).mailClass).toBe('normal');
  });

  it('newsletters and notifications are bulk', () => {
    expect(classifyMail({ headers: { 'list-unsubscribe': '<mailto:u@news.shop.de>' }, from: 'news@shop.de' }).mailClass).toBe('bulk');
    expect(classifyMail({ headers: {}, from: 'noreply@github.com' }).mailClass).toBe('bulk');
    expect(classifyMail({ headers: {}, from: 'deals@shop.de', labels: ['CATEGORY_PROMOTIONS'] }).mailClass).toBe('bulk');
  });

  it('the user rule for a sender wins over every signal', () => {
    expect(classifyMail({ headers: { 'x-spam-flag': 'YES' }, senderRule: 'normal' })).toMatchObject({ mailClass: 'normal', confidence: 1 });
    expect(classifyMail({ headers: {}, from: 'chef@firma.de', senderRule: 'bulk' }).mailClass).toBe('bulk');
  });

  it('a scanner hit on the mail is spam', () => {
    expect(classifyMail({ headers: {}, scannerHit: true }).mailClass).toBe('spam');
  });
});
