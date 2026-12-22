# Analyse du modèle relationnel actuel

**Date :** 19 décembre 2026  
**Périmètre :** lecture du code Solvia et du checkout local Twenty ; aucun code ni migration modifié pour cette étude.  
**Référence Twenty inspectée :** commit `cea9926adf597bd0252266893f6d8379d5f6f93b` dans `~/Desktop/E-commerce/solvia_fork/twenty`.

## 1. Synthèse

Solvia dispose d'une relation explicite, persistée dans une table dédiée. C'est un bon point de départ pour un moteur générique : l'identité de la relation n'est pas cachée dans un champ scalaire et la représentation des futurs Records reste ouverte.

Le modèle courant reste toutefois une définition de catalogue, et non un contrat exécutable de Record. Les quatre valeurs `cardinality` sont acceptées et persistées, mais aucune ligne Record ni lien Record n'existe pour appliquer leur sens. Le booléen `required` ne nomme pas son extrémité. Le type ne distingue pas les maxima des minima. `onDelete` n'est pas exécuté sur des données. Ces conclusions concordent avec les tests et le rapport de durcissement ; il ne faut donc pas interpréter les énumérations comme des garanties présentes.

Le contrat cible proposé dans [METADATA_RELATION_CONTRACT.md](./METADATA_RELATION_CONTRACT.md) conserve l'entité logique actuelle, mais lui donne deux extrémités et des bornes explicites. Il évite d'ajouter les concepts `RelationGroup`, `RelationRevision` ou un moteur générique d'arêtes tant qu'un besoin exécutable ne les justifie pas.

## 2. Solvia — modèle réellement présent

### 2.1 Domaine et API de persistance

`packages/metadata-engine/src/domain/metadata.types.ts` définit :

- `RelationCardinalitySchema` avec `ONE_TO_ONE`, `ONE_TO_MANY`, `MANY_TO_ONE`, `MANY_TO_MANY` ;
- `RelationDeleteBehaviorSchema` avec `RESTRICT`, `CASCADE`, `SET_NULL` ;
- une création stricte avec `targetObjectId`, `sourceName`, `targetName`, `cardinality`, `required` et `onDelete` ;
- une mise à jour possible du nom de chaque côté, de la cardinalité, de `required` et de `onDelete`, mais pas des IDs d'objets ;
- un `MetadataRelationDefinition` plat contenant `workspaceId`, `sourceObjectId`, `targetObjectId`, les deux noms, la cardinalité, le booléen et la révision.

Les schémas Zod rejettent les propriétés inconnues. Ils vérifient `required && SET_NULL` comme incohérent. Ils ne peuvent pas vérifier des liens Record qui n'existent pas. Le check SQL du même nom protège cette compatibilité de configuration, pas une FK de Record.

`packages/metadata-engine/src/application/metadata-engine.ts` délègue une création personnalisée au port. L'enregistrement système vérifie que les deux objets sont système. Une modification de relation vérifie l'origine protégée, `expectedVersion` et l'incompatibilité `required`/`SET_NULL`. Elle ne change pas les objets d'extrémité.

`packages/metadata-engine/src/application/metadata.repository.ts` expose les opérations par `sourceObjectId` pour lire, mettre à jour et supprimer une relation, et une liste incidente par objet. La relation est donc identifiée par un ID stable, mais l'accès individuel requiert aussi l'ancien objet source.

### 2.2 Schéma et règles PostgreSQL

`packages/database/src/metadata/metadata.entities.ts` et `packages/database/src/migrations/1710000000000-CreateMetadataEngine.ts` montrent une table `metadata_relation` avec une seule ligne par définition, deux IDs d'objets, deux noms, un champ d'énumération `cardinality`, `required`, `on_delete`, origine et version.

La migration :

- impose les quatre chaînes d'énumération et les trois valeurs de suppression ;
- impose des noms uniques séparément pour `(workspace_id, source_object_id, source_name)` et `(workspace_id, target_object_id, target_name)` ;
- référence les deux objets par des FKs composites incluant `workspace_id` ;
- applique `ON DELETE RESTRICT` aux deux objets d'extrémité ;
- ajoute des index de recherche par source et cible.

Ces FKs empêchent une relation de relier des objets de workspaces différents, même si la validation applicative échoue. Elles ne garantissent pas qu'un Record respecte `cardinality`.

Les contraintes de noms ne partagent pas un namespace SQL avec `metadata_field`, car les champs et relations sont dans des tables distinctes. Les contraintes source et cible sont également séparées. Il n'y a donc pas, dans la persistance actuelle, une contrainte unique commune à tous les noms visibles d'un objet ; il y a un risque d'ambiguïté future pour un Record Engine ou une API qui présente champs et relations comme propriétés d'un même Record. Ce risque est architectural à ce stade, pas un conflit de Records actuellement démontré.

### 2.3 Opérations, scopes et concurrence

`packages/database/src/metadata/postgres-metadata.repository.ts` confirme que :

- la création verrouille les deux objets dans l'ordre d'UUID défini par `lockObjects`, compte les relations incidentes et insère une seule ligne ;
- elle incrémente la version des deux objets ; une relation réflexive n'incrémente qu'une seule fois l'objet ;
- `listRelations` filtre le workspace, vérifie l'objet puis retourne les relations où l'ID est source **ou** cible ;
- `getRelation`, `updateRelation` et `deleteRelation` exigent workspace, source et ID de relation ;
- mise à jour et suppression verrouillent les deux objets dans un ordre stable puis verrouillent la relation et comparent la version ;
- les objets ne sont pas supprimés tant qu'une relation entrante ou sortante existe, selon le `RESTRICT` SQL interne.

Le plafond de relations par objet est contrôlé dans l'adaptateur sous verrou parent, comme documenté dans la revue de persistance. Il s'agit d'une limite de métadonnées, pas d'un maximum de Records liés.

### 2.4 Ce que les tests prouvent et ne prouvent pas

`packages/database/src/metadata/postgres-metadata.repository.integration.spec.ts` vérifie la FK de scope, l'isolation par UUID, les créations et mises à jour concurrentes, les relations réciproques, le verrouillage d'objets, la suppression et les limites de quantité. Les tests stockent les quatre valeurs de cardinalité et acceptent une relation réflexive.

Ces tests ne prouvent pas l'application de 1:1, 1:N, N:1 ou N:N aux Records : le repository ne possède pas de Record ou de table de liens de Records. Ils ne prouvent pas non plus l'absence de cycle dans une hiérarchie ; la relation réflexive est un test de stockage.

### 2.5 Constats confirmés, risque futur et protections existantes

| Catégorie | Constat |
| --- | --- |
| Protection confirmée | Les lectures et écritures SQL de relations sont scoped au workspace ; des FKs composites vérifient que les deux objets ont le scope relationnel indiqué. |
| Protection confirmée | Les collisions de noms relationnels par objet et par côté sont protégées par des contraintes uniques ; les IDs de relations restent stables lors des renames. |
| Protection confirmée | Les suppressions de métadonnées d'objet lié sont restreintes ; la création et mutation d'une relation utilisent des transactions et des versions. |
| Limite confirmée | Une cardinalité stockée n'est pas une contrainte de Record ; `required` n'est pas exécuté ; `onDelete` ne supprime pas de Records. |
| Ambiguïté confirmée | Le sens de `required` n'identifie pas une extrémité dans le type ; l'API permet la cardinalité seule sans bornes de participation par côté. |
| Risque futur | Les noms de relations ne sont pas réservés dans le même namespace que les noms de champs scalaires. |
| Risque futur | Modifier les cardinalités ou rendre une relation obligatoire ne fait aucune vérification de données, car il n'y a pas de Records à vérifier. Le Record Engine ne doit pas reprendre ce comportement comme garantie. |
| Risque futur | `CASCADE` et `SET_NULL` n'indiquent pas encore le côté et l'effet précis sur les futurs Records. La valeur est stockée seulement. |

## 3. Twenty — choix réellement observés

L'analyse a été limitée aux modules de métadonnées concernés dans le checkout local, et non déduite de la documentation distante.

### 3.1 Une relation classique est représentée par des champs appariés

Dans `packages/twenty-shared/src/types/RelationType.ts`, `RelationType` expose `MANY_TO_ONE` et `ONE_TO_MANY`. `FieldMetadataEntity` dans `packages/twenty-server/src/engine/metadata-modules/field-metadata/field-metadata.entity.ts` contient des références au champ relationnel inverse et à l'objet cible ; une relation n'est donc pas stockée comme l'unique définition binaire de Solvia.

`from-relation-create-field-input-to-flat-field-metadatas.util.ts` valide une charge de création, puis `generate-morph-or-relation-flat-field-metadata-pair.util.ts` génère deux métadonnées de champs complémentaires, chacune ciblant l'autre côté. L'utilitaire inverse les paramètres `MANY_TO_ONE` et `ONE_TO_MANY` pour l'autre champ. Le côté `MANY_TO_ONE` porte notamment le nom de colonne de jointure et un `onDelete` configuré à `SET_NULL` dans cette génération.

Cette paire fournit une expérience de navigation naturelle depuis les deux objets et rend explicite le champ qui détient la FK dans l'implémentation de Twenty. Elle rend cependant les invariants dépendants de la cohérence de deux métadonnées liées et de leur synchronisation pendant les migrations.

### 3.2 N:N via objet de jonction et relations polymorphes spécifiques

Le `RelationType` classique observé ne comporte pas de valeur N:N. Les validateurs de `junctionTargetFieldUniversalIdentifier` vérifient une relation côté `ONE_TO_MANY` et un champ cible distinct de type `MANY_TO_ONE` sur l'objet de jonction. Cela montre un chemin de représentation via un objet de jonction, et non une cardinalité N:N directement stockée dans ce type.

Le checkout distingue aussi `FieldMetadataType.RELATION` de `FieldMetadataType.MORPH_RELATION`. `FieldMetadataEntity` ajoute `morphId` et une contrainte exigeant sa présence pour un champ `MORPH_RELATION`. Cette capacité est spécifique au modèle Morph de Twenty et ne justifie pas une référence polymorphe libre dans Solvia. Elle doit être traitée comme un cas d'intégrité propre si Solvia adopte un jour des unions fermées.

### 3.3 Leçons pour Solvia

| Élément observé dans Twenty | Valeur | Coût ou limite pour Solvia | Orientation proposée |
| --- | --- | --- | --- |
| Champs relationnels appariés | L'inverse est directement exploitable par les APIs et l'interface | Cohérence de deux lignes et représentation liée à la propriété de FK | Une seule définition relationnelle avec deux extrémités |
| `MANY_TO_ONE` / `ONE_TO_MANY` et colonne de jointure explicite | Rend lisible le côté propriétaire physique d'une relation SQL | Peut confondre stockage et cardinalité du domaine | Déduire le stockage de la multiplicité sans l'inscrire comme sémantique propriétaire |
| Objet de jonction pour N:N enrichi | Lien requêtable avec ses propres champs | C'est une entité métier supplémentaire à gérer | Conserver le modèle d'objet associatif explicite |
| Morph relation séparée | Le polymorphisme n'est pas confondu avec une FK simple | L'intégrité, le ciblage et les migrations sont spécialisés | Reporter ; si besoin, union fermée et références typées |
| Validations de relation avant génération des métadonnées | Le type cible et les champs de jonction sont contrôlés | Validations applicatives seules ne remplacent pas les contraintes de données | Garder validation de métadonnées plus intégrité PostgreSQL au niveau Record |

## 4. Arbitrages à retenir

1. **Garder la relation explicite de Solvia.** Elle est plus proche d'un contrat transversal qu'une relation encodée uniquement comme deux champs.
2. **Ne pas garder une cardinalité globale sans extrémité.** Elle est remplacée à terme par des bornes min/max sur chacune des deux extrémités.
3. **Ne pas créer immédiatement `RelationEndpoint`, `RelationGroup` ou `RelationConstraint` comme tables génériques.** Les extrémités sont des valeurs de la définition binaire ; les règles connues ont des types précis.
4. **Faire des objets associatifs les porteurs d'attributs.** Cela réutilise les objets, champs, relations, permissions et requêtes au lieu d'inventer un mini-système de Records sur chaque arête.
5. **Traiter `onDelete` comme une politique du Record Engine.** Son nom actuel est insuffisant pour une suppression générique ; `RESTRICT` reste le défaut, `DETACH` a un sens distinct et `DELETE_REFERENCING_RECORD` est reporté.
6. **Différer l'historique immuable.** Le `version` actuel est un compteur optimiste. Les révisions publiées ne sont introduites qu'avec la consommation de schémas par le Record Engine.

## 5. Limites de cette étude

- La lecture vérifie le code source présent sur le disque et le hash de référence indiqué ci-dessus ; elle ne constitue pas une exécution complète de Twenty.
- Les effets des relations sur les Records de Twenty ne sont décrits que pour les générateurs et validations cités. Aucun comportement non observé n'est déduit d'un nom de type ou d'une documentation générale.
- Les choix de tables du futur Record Engine restent ouverts. Le contrat fixe les garanties et le sens des relations, pas une stratégie physique unique.
- Les scénarios métier servent de validation du contrat. Ils ne sont pas des fonctionnalités ou des politiques métier déjà implémentées dans Solvia.
