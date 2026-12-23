/**
 * @jest-environment node
 */
import { Parser } from '@json2csv/plainjs'
import { escapeCsvCell } from './csv-escape'

describe('escapeCsvCell', () => {
  it('leaves quoting to the CSV writer', () => {
    expect(escapeCsvCell('Dinner, drinks')).toBe('Dinner, drinks')
    expect(escapeCsvCell('5" pizza')).toBe('5" pizza')
    expect(escapeCsvCell('two\nlines')).toBe('two\nlines')
    expect(escapeCsvCell(null)).toBe('')
    expect(escapeCsvCell(undefined)).toBe('')
  })

  it('keeps the formula protection', () => {
    expect(escapeCsvCell('=SUM(A1)')).toBe("'=SUM(A1)")
    expect(escapeCsvCell('+1')).toBe("'+1")
    expect(escapeCsvCell('-1')).toBe("'-1")
    expect(escapeCsvCell('@cmd')).toBe("'@cmd")
    expect(escapeCsvCell('\tx')).toBe("'\tx")
    expect(escapeCsvCell('plain')).toBe('plain')
  })

  it('is quoted exactly once in the export, cells and header labels alike', () => {
    const parser = new Parser({
      fields: [
        { label: 'Description', value: 'title' },
        { label: escapeCsvCell('Bob, Jr'), value: 'bob' },
        { label: escapeCsvCell('=evil "name"'), value: 'evil' },
      ],
    })
    const csv = parser.parse([
      {
        title: escapeCsvCell('Dinner, drinks'),
        bob: escapeCsvCell('5" pizza'),
        evil: escapeCsvCell('=SUM(A1)'),
      },
      { title: escapeCsvCell('Alice, Bob'), bob: 12.5, evil: null },
    ])
    expect(csv).toBe(
      [
        `"Description","Bob, Jr","'=evil ""name"""`,
        `"Dinner, drinks","5"" pizza","'=SUM(A1)"`,
        `"Alice, Bob",12.5,`,
      ].join('\n'),
    )
  })
})
