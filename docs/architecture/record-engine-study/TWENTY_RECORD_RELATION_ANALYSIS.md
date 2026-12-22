# Relations d’enregistrements dans Twenty

## Modèle effectivement représenté

La relation est encodée dans des métadonnées de champs : champ source, type relation, identifiant d’objet cible, identifiant du champ cible et configuration. Le générateur de paire (`generate-morph-or-relation-flat-field-metadata-pair.util.ts` et `from-relation-create-field-input-to-flat-field-metadatas.util.ts`) crée la vue réciproque dans les métadonnées. Les deux champs sont une paire logique; ils ne créent pas deux clés étrangères.

Dans le type classique `RelationType`, les seules cardinalités sont MANY_TO_ONE et ONE_TO_MANY. Le côté MANY_TO_ONE porte la colonne de jointure et la FK; le côté inverse ONE_TO_MANY expose les records correspondants. Il n’y a pas de cardinalité native ONE_TO_ONE avec unicité de FK, ni de MANY_TO_MANY directe dans cet enum. Un objet de jonction avec deux relations M:1 exprime le cas N:N et permet d’ajouter ses propres champs, comme un rôle ou une date.

Les champs MORPH_RELATION constituent un mécanisme séparé. La structure de colonne génère une clé de jointure pour relation propriétaire; la relation polymorphe n’est pas équivalente à une FK PostgreSQL vers une cible unique connue. Il faut examiner les paramètres dédiés et contraintes runtime avant de lui attribuer des garanties identiques à une relation simple.

## Écriture et lecture relationnelles

`DataArgProcessorService.processField` interdit l’écriture directe du côté ONE_TO_MANY, valide un UUID de jointure fourni, et demande une opération explicite pour la relation propriétaire autrement qu’une clé brute. Les opérations connect/create/disconnect sont interprétées par le traitement de mutations imbriquées. Une relation peut donc être incluse dans une mutation, mais le parcours est plus complexe qu’une affectation arbitraire d’objet JSON.

La lecture racine charge des sélections explicites. `ProcessNestedRelationsHelper` résout les métadonnées cibles, extrait les IDs pour les relations to-one, charge une collection pour une relation to-many, applique les sélections/filters/order imbriqués et rattache les résultats au parent. Il borne concurrence et volume des sous-lectures. Le query builder emploie des clauses EXISTS pour certains filtres de relation afin de ne pas dupliquer les racines. `CommonFindManyQueryRunnerService` rejette les filtres/tris to-many qui nécessiteraient un join multiplicatif incompatible avec la pagination qu’il protège.

## Matrice des capacités constatées

| Capacité | Constat du code |
|---|---|
| MANY_TO_ONE / ONE_TO_MANY | Pris en charge comme deux côtés d’une paire; FK UUID au côté propriétaire et inverse résolu à partir des métadonnées. |
| ONE_TO_ONE | Pas de cardinalité classique dédiée dans `RelationType`; il faudrait une contrainte unique supplémentaire ou une convention non équivalente. |
| MANY_TO_MANY simple | Représentable par objet de jonction et deux relations M:1, pas comme primitive directe unique. |
| Relation enrichie | Objet de jonction est le mécanisme explicite qui peut porter des champs. |
| Polymorphisme | Il existe un type MORPH_RELATION séparé; ne pas le confondre avec FK SQL multi-cible garantie. |
| Auto-référence | Modèle possible si cible égale à l’objet source et la paire de champs satisfait les validations; la stratégie de cycle/profondeur est fonctionnelle et dépend des requêtes, pas d’une contrainte d’acyclicité SQL générale. |
| Hiérarchie | Peut être modélisée par référence parent/enfants; aucun stockage spécialisé d’arbre ni prévention générale des cycles n’a été identifié dans les fichiers examinés. |
| Suppression | FK du côté propriétaire porte ON DELETE configuré/défaut; soft-delete et hard-destroy ont des sémantiques distinctes. |
| Référence inter-workspace | Un champ simple et sa cible résident dans le contexte du même schéma workspace. La FK n’autorise pas naturellement la référence vers un autre schéma/workspace. |

## Intégrité et limites

La FK de la relation simple protège contre une référence orpheline dans le schéma cible, sous réserve que les tables soient installées et que la transaction DDL de création soit validée. Elle ne prouve pas une cardinalité unique côté cible pour un « one-to-one », une relation inverse incohérente si les métadonnées sont altérées hors du builder, ni une absence de cycle dans un arbre.

Les noms réciproques et liens par identifiant de champ sont résolus à partir des métadonnées; la cohérence repose donc sur les validations de création/édition et les migrations. Les opérations relationnelles imbriquées sont adaptées à l’API de records, mais imposent des limites de profondeur et de volume. Les relations many-to-many explicites réduisent l’ambiguïté et rendent les attributs de lien modélisables.

## Enseignements pour Solvia

Conserver la distinction d’une définition logique unique et de ses deux endpoints, l’orientation propriétaire/inverse explicite, les opérations de mutation nommées et l’objet associatif pour les relations enrichies. Solvia doit formaliser les cardinalités de chaque endpoint et leurs minima/maxima séparément, offrir une contrainte unique au propriétaire quand la cardinalité l’exige, et séparer relation polymorphe en union de cibles fermée de référence libre typée. Le contrat relationnel Solvia est défini dans le document antérieur `docs/architecture/metadata-engine/METADATA_RELATION_CONTRACT.md`; le présent document décrit uniquement ce qui est observé chez Twenty.

## Références de code

- `packages/twenty-server/src/engine/metadata-modules/field-metadata/interfaces/relation-type.interface.ts` — enum des deux cardinalités classiques.
- `packages/twenty-server/src/engine/metadata-modules/flat-field-metadata/utils/generate-morph-or-relation-flat-field-metadata-pair.util.ts` et `packages/twenty-server/src/engine/metadata-modules/flat-field-metadata/utils/from-relation-create-field-input-to-flat-field-metadatas.util.ts` — paire de définitions.
- `packages/twenty-server/src/engine/twenty-orm/table-shape/utils/build-workspace-table-shape.util.ts` et `packages/twenty-server/src/engine/workspace-manager/workspace-migration/workspace-migration-runner/utils/generate-column-definitions.util.ts` — propriétaire et colonne.
- `packages/twenty-server/src/engine/workspace-manager/workspace-migration/workspace-migration-runner/action-handlers/field/services/utils/build-many-to-one-foreign-key-definition.util.ts` et `packages/twenty-server/src/engine/workspace-manager/workspace-migration/workspace-migration-runner/action-handlers/field/services/utils/compute-foreign-key-on-delete.util.ts` — FK et onDelete.
- `packages/twenty-server/src/engine/api/common/common-args-processors/data-arg-processor/data-arg-processor.service.ts` — validation des opérations d’écriture de relation.
- `packages/twenty-server/src/engine/api/common/common-nested-relations-processor/process-nested-relations.helper.ts` — lecture imbriquée.

