self.addEventListener('message', event => {
  if (event.data?.type === 'SSN_CAN_ACTIVATE_SAFELY') {
    event.ports[0]?.postMessage({ type: 'SSN_GUARDED_UPDATE' })
  }
})
