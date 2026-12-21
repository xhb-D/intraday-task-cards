import unittest,importlib.util,tempfile,pathlib,os,json
from types import SimpleNamespace
from unittest.mock import patch
spec=importlib.util.spec_from_file_location('personal',pathlib.Path(__file__).with_name('personal-chime-control.py'));c=importlib.util.module_from_spec(spec);spec.loader.exec_module(c)
class PersonalControlTests(unittest.TestCase):
 def setUp(self):
  self.tmp=tempfile.TemporaryDirectory();self.base=pathlib.Path(self.tmp.name)/'ChimeHelper';c.prepare(self.base)
 def tearDown(self):self.tmp.cleanup()
 def test_unmarked_directory_refused(self):
  p=pathlib.Path(self.tmp.name)/'other';p.mkdir(mode=0o700)
  with self.assertRaises((ValueError,FileNotFoundError)):c.prepare(p)
 def test_symlink_directory_refused(self):
  p=pathlib.Path(self.tmp.name)/'alias';p.symlink_to(self.base)
  with self.assertRaises(ValueError):c.prepare(p)
 def test_atomic_commit_private_exact(self):
  p=self.base/'config/state.json';c.atomic(p,b'original');c.atomic(p,b'next');self.assertEqual(p.read_bytes(),b'next');self.assertEqual(p.stat().st_mode&0o777,0o600)
 def test_atomic_symlink_refused_preserves_target(self):
  other=self.base/'other';other.write_bytes(b'keep');p=self.base/'config/alias';p.symlink_to(other)
  with self.assertRaises(ValueError):c.atomic(p,b'overwrite')
  self.assertEqual(other.read_bytes(),b'keep')
 def test_binary_copy_verified_and_duplicate_noop(self):
  source=self.base/'source';source.write_bytes(b'binary fixture');c.copy_binary(source,self.base);dest=self.base/'bin/chime-helper';self.assertEqual(c.sha(source),c.sha(dest));self.assertEqual(dest.stat().st_mode&0o777,0o700);before=dest.stat().st_mtime_ns;c.copy_binary(source,self.base);self.assertEqual(dest.stat().st_mtime_ns,before)
 def test_update_retains_exact_old_binary(self):
  dest=self.base/'bin/chime-helper';c.atomic(dest,b'old',0o700);source=self.base/'new';source.write_bytes(b'new');backup=c.stopped_replace(source,self.base);self.assertEqual(backup.read_bytes(),b'old');self.assertEqual(dest.read_bytes(),b'new');c.copy_binary(backup,self.base);self.assertEqual(dest.read_bytes(),b'old')
 def test_keep_config_uninstall_preserves_snapshot_tls_unknown(self):
  (self.base/'applied-snapshot.json').write_bytes(b'snapshot fixture');(self.base/'tls/active.json').write_bytes(b'public metadata fixture');(self.base/'user-file').write_bytes(b'keep');(self.base/'bin/helper').write_bytes(b'fixture');c.remove_local(self.base,True);self.assertTrue((self.base/'applied-snapshot.json').exists());self.assertTrue((self.base/'tls/active.json').exists());self.assertTrue((self.base/'user-file').exists());self.assertFalse((self.base/'bin').exists())
 def test_full_scoped_uninstall(self):
  (self.base/'applied-snapshot.json').write_bytes(b'fixture');c.remove_local(self.base,False);self.assertFalse(self.base.exists())
 def test_full_cleanup_refuses_unknown_root_file(self):
  (self.base/'trading-fixture').write_bytes(b'preserve')
  with self.assertRaises(OSError):c.remove_local(self.base,False)
  self.assertEqual((self.base/'trading-fixture').read_bytes(),b'preserve')
 def test_binary_symlink_refused(self):
  source=self.base/'source';source.write_bytes(b'keep');(self.base/'bin/chime-helper').symlink_to(source)
  with self.assertRaises(ValueError):c.copy_binary(source,self.base)
  self.assertEqual(source.read_bytes(),b'keep')
 def test_packaged_first_install_uses_binary_without_building(self):
  binary=self.base/'candidate';binary.write_bytes(b'universal binary fixture');binary.chmod(0o700)
  snapshot=self.base/'initial.json';snapshot.write_bytes(b'empty snapshot fixture')
  args=SimpleNamespace(binary=str(binary),snapshot=str(snapshot),resume=False,staging=False)
  runtime={'capabilities':{'pageBoundPlayback':True}}
  with patch.object(c,'BASE',self.base),patch.object(c,'PLIST',self.base/'agent.plist'),patch.object(c,'service_loaded',return_value=False),patch.object(c.subprocess,'run',return_value=SimpleNamespace(returncode=1)),patch.object(c,'build_binary') as build,patch.object(c,'setup_tls'),patch.object(c,'output') as output,patch.object(c,'write_plist') as plist,patch.object(c,'ctl') as ctl,patch.object(c,'ready',return_value=runtime),patch.object(c,'installed_commands'),patch.object(c,'manifest'):
   c.install(args)
   build.assert_not_called()
   self.assertEqual((self.base/'bin/chime-helper').read_bytes(),binary.read_bytes())
   output.assert_called_once_with([self.base/'bin/chime-helper','--personal-tool','snapshot-copy',str(snapshot),self.base/'applied-snapshot.json'])
   plist.assert_called_once_with(False)
   ctl.assert_called_once_with('bootstrap')
 def test_old_loaded_helper_requests_explicit_upgrade(self):
  with patch.object(c,'BASE',self.base),patch.object(c,'service_loaded',return_value=True),patch.object(c,'verify_plist'),patch.object(c,'curl',return_value={'capabilities':{}}),patch.object(c,'installed_commands') as install,patch.object(c,'ctl') as ctl:
   with self.assertRaisesRegex(ValueError,'--update'):
    c.install(SimpleNamespace(resume=False))
   install.assert_not_called()
   ctl.assert_not_called()
 def test_renewal_not_due_has_no_keychain_or_restart(self):
  now=c.time.time()*1000;m={'leafNotAfter':now+100*86400000};c.jsonwrite(self.base/'tls/active.json',m)
  with patch.object(c,'BASE',self.base),patch.object(c,'command')as command:
   c.renewal(type('Args',(),{'resume':False,'force':False})());command.assert_not_called()
 def test_renewal_existing_pending_refused(self):
  c.jsonwrite(self.base/'tls/active.json',{'leafNotAfter':0});c.jsonwrite(self.base/'tls/renewal-pending.json',{})
  with patch.object(c,'BASE',self.base):
   with self.assertRaisesRegex(ValueError,'Pending renewal'):c.renewal(type('Args',(),{'resume':False,'force':True})())
 def test_renewal_validation_failure_rolls_back_exact_metadata(self):
  old={'leafNotAfter':0,'generation':'old','leafLabel':'old'};new={'leafNotAfter':9999999999999,'generation':'candidate','leafLabel':'new'};c.jsonwrite(self.base/'tls/active.json',old)
  def checked(args):
   if 'check' in args:raise ValueError('normal trust failed')
   return 'imported'
  with patch.object(c,'BASE',self.base),patch.object(c,'service_loaded',return_value=True),patch.object(c,'paused'),patch.object(c,'bootout'),patch.object(c,'leaf_generation',return_value=new),patch.object(c,'output',side_effect=checked),patch.object(c,'ctl')as ctl:
   with self.assertRaisesRegex(ValueError,'normal trust'):c.renewal(type('Args',(),{'resume':False,'force':True})())
   self.assertEqual(json.loads((self.base/'tls/active.json').read_text()),old);ctl.assert_called_once_with('bootstrap');self.assertTrue((self.base/'tls/renewal-pending.json').exists())
 def test_renewal_resume_rejects_wrong_active_identity(self):
  c.jsonwrite(self.base/'tls/active.json',{'leafNotAfter':0});c.jsonwrite(self.base/'tls/renewal-pending.json',{'candidate':{'generation':'different'}})
  with patch.object(c,'BASE',self.base),patch.object(c,'ready')as ready:
   with self.assertRaisesRegex(ValueError,'metadata mismatch'):c.renewal(type('Args',(),{'resume':True,'force':False})())
   ready.assert_not_called()
 def test_unknown_full_cleanup_refused_before_keychain(self):
  (self.base/'unknown-trading-fixture').write_bytes(b'keep')
  with patch.object(c,'BASE',self.base),patch.object(c,'command')as command:
   with self.assertRaisesRegex(ValueError,'before Keychain'):c.uninstall(type('Args',(),{'full_cleanup':True})())
   command.assert_not_called();self.assertTrue((self.base/'tls').exists())
if __name__=='__main__':unittest.main()
