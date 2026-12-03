import entries from './instincts26.json'

export const INSTINCTS_ARCHIVE_TITLE = 'Instincts ’26 Archive'
const scheduleUrl = 'https://www.ssnsnucinstincts.com/schedule'

export const instinctsArchive = entries.map(event => ({
  ...event,
  fest: 'Instincts',
  archiveUrl: scheduleUrl,
}))

export const instinctArchiveById = new Map(instinctsArchive.map(event => [event.id, event]))
