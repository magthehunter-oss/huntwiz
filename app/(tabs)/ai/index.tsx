import { SafeAreaView } from 'react-native-screens/experimental';
import ChatScreen from '../../../components/ChatScreen';

/** Fixed composer needs the native tab safe area, not a ScrollView inset. */
export default function AITab() {
  return (
    <SafeAreaView edges={{ bottom: true }} style={{ flex: 1 }}>
      <ChatScreen presentation="tab" />
    </SafeAreaView>
  );
}
