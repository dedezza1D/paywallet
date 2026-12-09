import { errorMessage, money, useAuth, useDemoInfo } from '@paywallet/core'
import { router } from 'expo-router'
import { useState } from 'react'
import { Text, View } from 'react-native'
import { Button, colors, Notice } from './ui'

export function DemoEntry() {
  const demo = useDemoInfo()
  const { startDemo } = useAuth()
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  if (!demo.data) return null

  const start = async () => {
    setBusy(true)
    setError(undefined)
    try {
      await startDemo()
      router.replace('/')
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <View style={{ marginBottom: 24, paddingBottom: 20, borderBottomWidth: 1, borderColor: colors.line }}>
      <Button title="Try the demo, no sign-up" onPress={start} loading={busy} />
      <Text style={{ color: colors.muted, fontSize: 12, textAlign: 'center', marginTop: 8 }}>
        Opens a throwaway account with {money(demo.data.initialBalance)} of fake money. Everything is wiped every night.
        To go through sign-up and the emailed code instead, use your own email below.
      </Text>
      {error && <Notice>{error}</Notice>}
    </View>
  )
}
