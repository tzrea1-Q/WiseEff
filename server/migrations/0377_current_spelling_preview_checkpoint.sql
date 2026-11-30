-- A preview can reuse the synchronizer's certificate for the installed base,
-- including deployments that have no compatible preview snapshot for it.
create view catalog_publication.current_spelling_preview_checkpoint with (security_barrier=true) as
  select a.id as artifact_id, r.id as release_id, r.release_digest, c.version,
         c.proof_bytes, c.proof_checksum, c.target_checksum,
         coalesce(c.target_bytes, a.artifact_bytes) as target_bytes,
         c.compiled_model_digest, c.toolchain_digest, c.materialization_fingerprint,
         (c.artifact_checksum=a.bytes_checksum and a.target_release_id=r.id and a.target_release_digest=r.release_digest
          and r.compiled_model_digest=c.compiled_model_digest and r.toolchain_digest=c.toolchain_digest
          and m.compiled_fingerprint=c.materialization_fingerprint and m.database_fingerprint=c.materialization_fingerprint
          and ((a.storage_format='full' and c.target_bytes is not null) or
               (a.storage_format='successor-v1' and c.target_bytes is null and c.target_checksum=a.bytes_checksum))) as pins_match
    from parameter_catalog.catalog_state s
    join parameter_catalog.catalog_releases r on r.id=s.current_catalog_release_id
    join catalog_publication.release_artifacts a on a.artifact_digest=r.release_digest
    join catalog_publication.activation_checkpoints c on c.artifact_id=a.id and c.artifact_digest=a.artifact_digest
    join catalog_publication.checkpoint_epoch e on e.singleton and e.generation=c.generation
    left join parameter_catalog.catalog_materializations m on m.release_id=r.id
   where s.singleton;
alter view catalog_publication.current_spelling_preview_checkpoint owner to catalog_migration_owner;
revoke all on catalog_publication.current_spelling_preview_checkpoint from public;
grant select on catalog_publication.current_spelling_preview_checkpoint to catalog_baseline_reader_role;
