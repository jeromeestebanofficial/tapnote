import 'package:shared_preferences/shared_preferences.dart';

/// Keeps the daemon address and this device's key between runs of the app.
class TapnoteStore {
  static const _address = 'tapnote.address';
  static const _key = 'tapnote.key';

  Future<({String? address, String? key})> load() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      return (address: prefs.getString(_address), key: prefs.getString(_key));
    } catch (_) {
      return (
        address: null,
        key: null
      ); // no storage (tests, unusual platforms): pair again
    }
  }

  Future<void> save({required String address, required String key}) async {
    try {
      final prefs = await SharedPreferences.getInstance();
      await prefs.setString(_address, address);
      await prefs.setString(_key, key);
    } catch (_) {
      // Kept in memory for this run only.
    }
  }

  Future<void> forgetKey() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      await prefs.remove(_key);
    } catch (_) {}
  }
}
