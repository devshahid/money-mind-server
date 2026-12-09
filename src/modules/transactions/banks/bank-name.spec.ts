import { normalizeBankName } from './bank-name';

describe('normalizeBankName', () => {
  it.each([
    ['HDFC', 'HDFC Bank'],
    ['IDFC', 'IDFC FIRST Bank'],
    ['IDFC first bank', 'IDFC FIRST Bank'],
    ['DCB', 'DCB Bank'],
    ['SBI', 'State Bank of India'],
    ['hdfc BANK', 'HDFC Bank'],
  ])('normalizes %s to %s', (input, expected) => {
    expect(normalizeBankName(input)).toBe(expected);
  });

  it('trims custom bank names without changing their casing', () => {
    expect(normalizeBankName('  My Local Bank  ')).toBe('My Local Bank');
  });
});
