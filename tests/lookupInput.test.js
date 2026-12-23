import { describe, expect, it } from 'vitest';
import { classifyLookupInput } from '../shared/lookupInput.js';

describe('classifyLookupInput', () => {
  it('treats letters-only input as an associate login and prefixes pc99', () => {
    expect(classifyLookupInput('stowerb')).toMatchObject({
      kind: 'user',
      login: 'stowerb',
      query: 'pc99stowerb',
    });
    expect(classifyLookupInput('  StowerA ')).toMatchObject({ query: 'pc99stowera' });
  });

  it('accepts an already prefixed pc99 login', () => {
    expect(classifyLookupInput('pc99stowera')).toMatchObject({ kind: 'user', login: 'stowera' });
  });

  it('recognizes totes', () => {
    for (const value of ['tsX1c34iy93', 'tsXSA901314', 'csXhhniwq73', 'paX0099']) {
      expect(classifyLookupInput(value)).toMatchObject({ kind: 'container', type: 'tote', query: value });
    }
  });

  it('reads a letters-only csX as a cart, not a login', () => {
    expect(classifyLookupInput('csXhbyjrsav')).toMatchObject({ kind: 'container', query: 'csXhbyjrsav' });
  });

  it('fixes the case of totes typed with Caps Lock on', () => {
    const cases = {
      TSxsa901314: 'tsXSA901314',
      TSXSA901314: 'tsXSA901314',
      tsxsa901314: 'tsXSA901314',
      TSx09HRUVZF: 'tsX09hruvzf',
      CSxHBYJRSAV: 'csXhbyjrsav',
      CSXHHNIWQ73: 'csXhhniwq73',
      PAx00AB99: 'paX00ab99',
    };
    for (const [typed, expected] of Object.entries(cases)) {
      expect(classifyLookupInput(typed)).toMatchObject({ kind: 'container', query: expected });
    }
  });

  it('upper-cases product barcodes and lower-cases logins typed with Caps Lock on', () => {
    expect(classifyLookupInput('x001ifufo5')).toMatchObject({ type: 'fnsku', query: 'X001IFUFO5' });
    expect(classifyLookupInput('X001İFUFO5')).toMatchObject({ type: 'fnsku', query: 'X001IFUFO5' });
    expect(classifyLookupInput('b01ai2ygk4')).toMatchObject({ type: 'asin', query: 'B01AI2YGK4' });
    expect(classifyLookupInput('lpnuin14157565')).toMatchObject({ type: 'lpn', query: 'LPNUIN14157565' });
    expect(classifyLookupInput('14157565')).toMatchObject({ kind: 'product', type: 'lpn', query: 'LPNUIN14157565' });
    expect(classifyLookupInput('3245')).toMatchObject({ kind: 'container', query: 'tsXSA903245' });
    expect(classifyLookupInput('STOWERB')).toMatchObject({ kind: 'user', query: 'pc99stowerb' });
    expect(classifyLookupInput('STOWERİ')).toMatchObject({ kind: 'user', login: 'stoweri' });
  });

  it('recognizes product barcodes', () => {
    expect(classifyLookupInput('B0CV7PGS46')).toMatchObject({ kind: 'product', type: 'asin', query: 'B0CV7PGS46' });
    expect(classifyLookupInput('x002j1rfbd')).toMatchObject({ kind: 'product', type: 'fnsku', query: 'X002J1RFBD' });
    expect(classifyLookupInput('LPNUIN133547542')).toMatchObject({ kind: 'product', type: 'lpn' });
  });

  it('recognizes bin addresses', () => {
    expect(classifyLookupInput('p-1-a200a100')).toMatchObject({ kind: 'location', query: 'P-1-A200A100' });
  });

  it('expands a 4-digit number to a tsXSA90 tote', () => {
    expect(classifyLookupInput(' 3245 ')).toMatchObject({ kind: 'container', type: 'tote', query: 'tsXSA903245' });
    expect(classifyLookupInput('32456')).toMatchObject({ type: 'container', query: '32456' });
  });

  it('falls back to a container for any other id with a digit', () => {
    for (const value of ['1234567', 'TOT0001']) {
      expect(classifyLookupInput(value)).toMatchObject({ kind: 'container', query: value });
    }
  });

  it('undoes the Turkish keyboard: * is -, ı / İ are i / I', () => {
    expect(classifyLookupInput('P*1*D211Y400')).toMatchObject({ kind: 'location', query: 'P-1-D211Y400' });
    expect(classifyLookupInput('p*1*d211y400')).toMatchObject({ kind: 'location', query: 'P-1-D211Y400' });
  });

  it('reads the tsCRET / SCCRET totes in any case', () => {
    for (const [typed, query] of [
      ['tsCRETUNSE529', 'tsCRETUNSE529'],
      ['TSCRETUNSE529', 'tsCRETUNSE529'],
      ['tscretsell1532', 'tsCRETSELL1532'],
      ['TScretSELL1532', 'tsCRETSELL1532'],
      ['SCCRETSELL014', 'SCCRETSELL014'],
      ['sccretsell014', 'SCCRETSELL014'],
      ['ScCretSell014', 'SCCRETSELL014'],
    ]) {
      expect(classifyLookupInput(typed)).toMatchObject({ kind: 'container', type: 'tote', query });
    }
  });

  it('reads a login typed on a Turkish keyboard', () => {
    expect(classifyLookupInput('AHMETİ')).toMatchObject({ kind: 'user', login: 'ahmeti' });
    expect(classifyLookupInput('ahmetçelık')).toMatchObject({ kind: 'user', login: 'ahmetcelik' });
    expect(classifyLookupInput('ŞÜKRÜÖĞ')).toMatchObject({ kind: 'user', login: 'sukruog' });
  });

  it('reads an EAN / UPC barcode as a product scan', () => {
    expect(classifyLookupInput('8690504012345')).toMatchObject({ kind: 'product', type: 'ean', query: '8690504012345' });
    expect(classifyLookupInput('012345678905')).toMatchObject({ kind: 'product', type: 'ean' });
  });

  it('returns null for empty input', () => {
    expect(classifyLookupInput('   ')).toBeNull();
  });
});
