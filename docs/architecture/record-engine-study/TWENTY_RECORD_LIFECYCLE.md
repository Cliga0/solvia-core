# Cycle de vie des enregistrements dans Twenty

## Création

### Entrée et résolution

Les adaptateurs identifient le workspace à partir du contexte d’authentification et l’objet à partir de la route REST ou du resolver GraphQL généré. `RestApiBaseHandler.buildCommonOptions` et le contexte créé pour les resolvers chargent les métadonnées aplaties de workspace, les champs, les index et les identifiants d’objets. Les noms de table ne viennent pas du client.

### Validation des valeurs

`CommonBaseQueryRunnerService` centralise préparation, validation d’arguments et contexte de requête. `DataArgProcessorService.process` bâtit une correspondance nom de champ/identifiant et jointure depuis les métadonnées, rejette les noms inconnus, vérifie les valeurs nulles de champs non-nullables sans défaut, ignore les propriétés `undefined` pour préserver les mises à jour partielles et interdit l’écriture des champs formule et TS_VECTOR. Il applique ensuite les validateurs/transforms correspondant au type (UUID, date, nombre, sélecteur/options, JSON, structures composites, etc.).

Pour une relation, un côté ONE_TO_MANY n’est pas directement inscriptible. Un côté propriétaire MANY_TO_ONE accepte une clé de jointure UUID ou une opération relationnelle explicite telle que connect/create/disconnect. Le `RelationNestedQueries`/traitement imbriqué exécute ces opérations et la profondeur de création relationnelle est bornée. La validation du processeur applicatif ne remplace pas la FK SQL.

### Écriture et effets

`CommonCreateOneQueryRunnerService` délègue à la voie many avec un seul élément. Le runner résout l’objet de stockage depuis les métadonnées, prépare les relations imbriquées, puis demande l’insertion au `WorkspaceRepository`. Ce dépôt contrôle permissions d’opération/champs/lignes, prépare les colonnes et valeurs système selon le chemin, exécute l’insertion, applique les colonnes/formules ou règles supplémentaires pertinentes et produit les événements. Les écritures en lot sont plafonnées. Le code peut ouvrir une transaction pour des créations imbriquées ou opérations partageant plusieurs enregistrements; une insertion simple peut rester une opération SQL sans transaction explicite multi-étapes.

Le résultat est relu/transformé selon la sélection. Une création peut échouer au contrôle d’accès post-écriture si le record créé ne serait pas lisible par le principal. Les callbacks des événements et certains hooks après commit sont différés lorsque l’opération possède une transaction. Ils ne constituent pas une garantie universelle d’outbox transactionnelle durable.

Les champs système ne sont pas tous attribuables à un unique hook d’insertion. Pour les objets personnalisés, `ObjectSystemFieldsOnCreateSideEffectHandlerService` provisionne `id`, `createdAt`, `updatedAt`, `deletedAt`, `createdBy`, `updatedBy` et `position`; `searchVector` est provisionné à part. Dans le chemin create-many inspecté, `getRecordWithoutCreatedBy` retire la valeur client `createdBy` lors de l’actualisation d’un record déjà présent en upsert. Cela établit une protection sur ce chemin précis, pas un mécanisme universel identifié qui renseigne de manière identique chaque champ système pour tous les objets et écritures.

## Lecture

`CommonFindOneQueryRunnerService` construit un filtre identifié, applique le filtre soft-delete par défaut et ne sélectionne que les champs autorisés/demandés. `CommonFindManyQueryRunnerService` valide filter/order, ajoute un ordre stable avec ID comme départage, produit un curseur de pagination et lit `limit + 1` pour calculer `hasNextPage`. Il peut aussi calculer agrégats et total si demandés. Un offset est accepté, mais les curseurs sont le chemin de pagination stable privilégié.

Les filtres et tris sont vérifiés contre les métadonnées et construits en SQL paramétré. Les chemins to-many qui dupliqueraient les lignes sont rejetés dans certains filtres/ordres de find-many : le code explique qu’un JOIN multiplicatif associé à LIMIT rendrait la page incorrecte. Le query builder utilise aussi EXISTS pour filtrer par relation sans dupliquer les lignes racines.

Les relations sélectionnées sont chargées par `ProcessNestedRelationsHelper` après la requête racine. Il collecte des IDs uniques, exécute des lectures par relation, limite la concurrence de ces tâches à quatre, et impose des plafonds de résultats relationnels. Cela réduit le N+1 naïf mais ne rend pas tout arbre de relations à coût constant : coût et cardinalité croissent avec la sélection imbriquée et doivent être limités.

Les lectures peuvent utiliser la réplique via le dépôt de lecture. Cette séparation peut introduire la latence normale de réplication; le code montré ne promet pas une lecture après écriture cohérente sur replica.

### Recherche globale

La recherche texte globale est un chemin séparé (`packages/twenty-server/src/engine/core-modules/search/services/search.service.ts`), pas seulement un opérateur de filtre sur chaque champ. Il sélectionne les objets actifs et recherchables, lit les métadonnées de search fields et utilise le TS_VECTOR généré/indexé GIN. Les résultats sont classés par `ts_rank_cd`, puis `ts_rank` et ID, avec curseur; le nombre d’objets traité par groupe est cinq. Lorsqu’une recherche CJK ne renvoie rien et qu’il n’y a pas de curseur, une recherche substring ILIKE de secours est exécutée avec timeout. Ce chemin spécialisé est utile à Twenty, mais ne constitue pas un moteur de recherche universel ou un contrat d’indexation de chaque champ Solvia.

## Modification

`CommonUpdateOne` délègue à la voie update-many avec le filtre ID. `CommonUpdateManyQueryRunnerService.computeArgs` traite uniquement le patch fourni et `run` appelle `runFilteredMutation`. Les mutations sans filtre sont refusées; le query builder mutation n’accepte pas des JOIN/EXISTS de sélection non filtrés par ligne, ce qui empêche qu’une requête de lecture avec relation soit convertie naïvement en modification.

Le dépôt contrôle l’autorisation et la visibilité des lignes, exécute la mutation SQL, traite les relations si l’opération le demande, recalcule les propriétés dérivées concernées et émet l’événement approprié. Les mises à jour partielles conservent les champs absents; null explicite reste une tentative de mise à null soumise à la nullabilité. Le code inspecté n’expose pas un contrat générique de version optimiste obligatoire pour chaque record comme le fait le Metadata Engine Solvia pour ses définitions. Il ne faut donc pas attribuer à Twenty une protection universelle par expectedVersion.

## Suppression, restauration et destruction

`CommonDeleteOne`/`CommonDeleteMany` réalisent l’opération logique `soft-delete` (champ `deletedAt` si l’objet le possède). Les find standards excluent les records supprimés, avec des options pour les inclure selon les opérations. `CommonRestoreOne/Many` restaurent. `CommonDestroyOne/Many` réalisent la destruction physique et constituent une opération distincte. Les noms REST/GraphQL distinguent donc delete, restore et destroy.

Les relations propriétaire sont des clés étrangères PostgreSQL; leur politique `onDelete` découle de la métadonnée relationnelle, avec un défaut de conversion vers CASCADE dans le helper de migration. La suppression physique peut ainsi déclencher le comportement FK réellement installé. Le soft-delete n’est pas une cascade SQL : visibilité, relation et workflows associés sont gérés par la logique applicative et les clés restent présentes tant que la ligne subsiste. Il faut distinguer cette suppression de la restriction d’accès et d’une suppression métier complète.

## Transactions et événements

`WorkspaceDataSource.transaction` intercepte l’émission d’événements et certains traitements de stock pour les placer dans une liste de callbacks `afterCommit`. L’utilitaire `runInRollbackSafeTransaction` gère le BEGIN/COMMIT/ROLLBACK. Les exceptions des callbacks après commit sont journalisées et n’annulent pas une transaction déjà commise. Les événements alimentent ensuite des listeners et queues. Les éléments consultés montrent un ordre après commit, pas une table outbox assurant à elle seule la livraison au moins une fois après un crash entre commit et dispatch.

## Points établis et non établis

- Établi : create/update/delete passent par runners communs; validateur dynamique par métadonnées; pagination curseur; permissions côté serveur; relation imbriquée; soft-delete et destroy séparés.
- Établi : la forme des opérations one délègue à des opérations many avec filtre ID pour plusieurs mutations.
- Non établi comme garantie générale : contrôle optimiste de tous les enregistrements, historique d’événements durable, cohérence read-after-write sur réplique, et disponibilité sans interruption de toutes les migrations.

