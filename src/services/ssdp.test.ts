import {describe, expect, it} from 'vitest'
import {describe as describeDevice, locationOf} from './ssdp'

const ANSWER = [
  'HTTP/1.1 200 OK',
  'CACHE-CONTROL: max-age=1800',
  'LOCATION: http://192.168.0.23:16150/description.xml',
  'ST: urn:schemas-upnp-org:device:MediaRenderer:1',
  'USN: uuid:bf3f3ffe::urn:schemas-upnp-org:device:MediaRenderer:1',
  '',
  '',
].join('\r\n')

const DESCRIPTION = `<?xml version="1.0"?>
<root><device>
  <friendlyName>Living room TV &amp; sound</friendlyName>
  <UDN>uuid:bf3f3ffe-777f-4b77-abb9-e7fc7ff7bfff</UDN>
  <serviceList><service>
    <serviceType>urn:schemas-upnp-org:service:AVTransport:1</serviceType>
    <controlURL>/AVTransport/control</controlURL>
  </service></serviceList>
</device></root>`

describe('locationOf', () => {
  it('reads the description address from an answer, whatever the header case', () => {
    expect(locationOf(ANSWER)).toBe('http://192.168.0.23:16150/description.xml')
    expect(locationOf(ANSWER.replace('LOCATION', 'Location'))).toBe('http://192.168.0.23:16150/description.xml')
    expect(locationOf('HTTP/1.1 200 OK\r\n\r\n')).toBeNull()
  })
})

describe('describe', () => {
  it('names a device that can play what it is sent, by its identity', () => {
    expect(describeDevice(DESCRIPTION, 'http://192.168.0.23:16150/description.xml')).toEqual({
      name: 'Living room TV & sound',
      location: 'http://192.168.0.23:16150/description.xml',
      udn: 'uuid:bf3f3ffe-777f-4b77-abb9-e7fc7ff7bfff',
    })
  })

  // A speaker or a router answers the search too, and cannot show a film.
  it('leaves out a device without AVTransport', () => {
    expect(describeDevice('<root><device><friendlyName>Router</friendlyName></device></root>', 'http://192.168.0.1/')).toBeNull()
  })
})
