# Firm reason: 2 (independent oracle: generates/verifies fixtures, vectors, or formal proofs outside Coax)
"""Compatibility/migration/alpha conformance against newly compiled schemas."""
import unittest
from google.protobuf import descriptor_pb2
from openagents.engine.v1.assets_pb2 import AssetProfileCatalog
from openagents.pylon.v1alpha1.mesh_pb2 import PoolAggregate, ServiceReceipt
from compatibility import check, parse
from protocol import ROOT, REGISTRY, CONFIG, canonical_id, migrate_catalog, check_profile, module_paths
from validate import validate


class ProtocolTests(unittest.TestCase):
    def test_module_exclusions_keep_legacy_and_reject_missing_paths(self):
        nostr = module_paths('nostr', CONFIG['modules']['nostr'])
        self.assertIn('nostr/event/v1alpha1/event.proto', nostr)
        self.assertNotIn('nostr/block/mp/v1alpha1/project.proto', nostr)
        self.assertIn('nostr/block/mp/v1alpha1/project.proto', CONFIG['profiles']['block-project'])
        self.assertNotIn('nostr/block/gs/v1alpha1/signature.proto', nostr)
        self.assertIn('nostr/block/gs/v1alpha1/signature.proto', CONFIG['profiles']['block-git-signature'])
        for path, profile in (('nostr/block/pl/v1alpha1/lease.proto', 'block-push-lease'), ('nostr/block/rs/v1alpha1/read_state.proto', 'block-read-state')):
            self.assertNotIn(path, nostr)
            self.assertIn(path, CONFIG['profiles'][profile])
        with self.assertRaises(ValueError):
            module_paths('broken', {'roots': ['nostr'], 'exclude': ['missing.proto']})

    def test_module_exclusions_preserve_legacy_roots(self):
        owned = module_paths('owned', CONFIG['modules']['owned'])
        nostr = module_paths('nostr', CONFIG['modules']['nostr'])
        self.assertIn('openagents/options/v1alpha1/options.proto', owned)
        self.assertNotIn('openagents/options/v1alpha2/numeric.proto', owned)
        self.assertIn('nostr/event/v1alpha1/event.proto', nostr)
        self.assertNotIn('nostr/event/v1alpha2/event.proto', nostr)
        with self.assertRaises(ValueError):
            module_paths('broken', {'roots': ['nostr'], 'exclude': ['not-present.proto']})
        self.assertIn('nostr/event/v1alpha2/event.proto', CONFIG['profiles']['nostr-event-v1alpha2'])

    def test_alpha_options_presence_and_bounds(self):
        receipt = ServiceReceipt(buyer=b'\x11' * 32, provider=b'\x22' * 32, pylon='pylon-1', started_at=0)
        validate(receipt)
        self.assertTrue(ServiceReceipt.FromString(receipt.SerializeToString()).HasField('started_at'))
        bad_hash = ServiceReceipt(buyer=b'short')
        with self.assertRaises(ValueError):
            validate(bad_hash)
        bad_pylon = ServiceReceipt(pylon='p' * 65)
        with self.assertRaises(ValueError):
            validate(bad_pylon)
        pool = PoolAggregate(rate=list(range(60)))
        validate(pool)
        pool.rate.append(60)
        with self.assertRaises(ValueError):
            validate(pool)

    def test_alpha_unknown_fields_remain_transient(self):
        receipt = ServiceReceipt(buyer=b'\x11' * 32, provider=b'\x22' * 32, pylon='pylon-1')
        data = receipt.SerializeToString() + b'\x98\x06\x01'
        decoded = ServiceReceipt.FromString(data)
        validate(decoded)
        self.assertIn(b'\x98\x06\x01', decoded.SerializeToString())

    def test_real_legacy_catalog_round_trip(self):
        original_bytes = (ROOT/'compatibility/asset-profiles-v1-20261027.pb').read_bytes()
        old = AssetProfileCatalog.FromString(original_bytes)
        new = migrate_catalog(old)
        names = [p.id for p in new.profiles]
        self.assertIn('metareal-grid-v1', names)
        self.assertIn('metareal-town-v1', names)
        self.assertEqual(migrate_catalog(new), new)
        self.assertEqual(old.SerializeToString(deterministic=True), original_bytes)
        for before, after in zip(old.profiles, new.profiles):
            self.assertEqual(before.files, after.files)
            self.assertEqual(before.scene_id, after.scene_id)

    def test_aliases_are_exact_and_do_not_rewrite_signatures(self):
        for row in REGISTRY['entries']:
            if row['kind'] == 'signature-domain':
                with self.assertRaises(ValueError):
                    canonical_id(row['legacy_id'])
            else:
                self.assertEqual(canonical_id(row['legacy_id']), row['canonical_id'])
                self.assertEqual(canonical_id(row['canonical_id']), row['canonical_id'])
        with self.assertRaises(ValueError):
            canonical_id('not-a-registered-id')

    def test_catalog_collision_and_unknown_evidence(self):
        old = AssetProfileCatalog.FromString((ROOT/'compatibility/asset-profiles-v1-20261027.pb').read_bytes())
        canonical = migrate_catalog(old)
        old.profiles.add().CopyFrom(canonical.profiles[0])
        with self.assertRaises(ValueError):
            migrate_catalog(old)
        data = canonical.SerializeToString() + b'\x98\x06\x01'
        copied = migrate_catalog(AssetProfileCatalog.FromString(data))
        self.assertIn(b'\x98\x06\x01', copied.SerializeToString())

    def test_breaking_presence_or_field_type_is_rejected(self):
        baseline = parse((ROOT/'compatibility/host-reach-v1-20261027.descriptor.pb').read_bytes())
        candidate = descriptor_pb2.FileDescriptorSet()
        candidate.CopyFrom(baseline)
        field = next(f for file in candidate.file for msg in file.message_type for f in msg.field)
        field.type = descriptor_pb2.FieldDescriptorProto.TYPE_BYTES if field.type != 12 else 9
        self.assertTrue(check(baseline, candidate))
        candidate.CopyFrom(baseline)
        field = next(f for file in candidate.file for msg in file.message_type for f in msg.field if f.proto3_optional)
        field.proto3_optional = False
        self.assertTrue(check(baseline, candidate))

    def test_consumer_profiles_are_selected(self):
        for name, roots in CONFIG['profiles'].items():
            self.assertTrue(roots)
            self.assertTrue(all(path.startswith(('openagents/', 'nostr/')) for path in roots), name)
        self.assertFalse(any('third_party' in root for root in CONFIG['profiles']['metareal']))

    def test_foreign_dependency_cannot_enter_engine_profile(self):
        descriptor = descriptor_pb2.FileDescriptorSet()
        for root in CONFIG['profiles']['metareal']:
            descriptor.file.add(name=root, package='openagents.engine.v1')
        descriptor.file.add(name='lightning.proto', package='lnrpc')
        with self.assertRaises(ValueError):
            check_profile('metareal', descriptor)
