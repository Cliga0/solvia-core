# Revue de sécurité du Metadata Engine

Date : 19 décembre 2026

## Identité et workspace

Toutes les routes metadata sont sous `/v1/metadata/workspaces/:workspaceId` et utilisent `MetadataWorkspaceScopeGuard`. Avec un principal de confiance, le workspace du chemin doit correspondre au workspace du principal. Sans principal, seul le mode `NODE_ENV=development`, une connexion socket loopback directe et l’en-tête local correspondant sont acceptés. Les en-têtes de transfert d’adresse client sont refusés dans cette voie. En production sans principal, la réponse est 401 ; avec un principal incohérent, elle est 403.

L’API n’intègre pas encore de provider d’authentification. Le type `request.workspacePrincipal` est un contrat d’intégration, pas une authentification réalisée par Solvia. L’API ne doit donc pas être publiée avant que l’hôte établisse ce principal depuis une session ou un jeton vérifié. L’UUID fourni par le client n’autorise aucun accès.

Le raccourci de développement exige que le processus soit configuré en `development`. Derrière un reverse proxy qui ouvre une connexion loopback vers l’API, l’adresse socket ne prouve pas à elle seule que le client d’origine est local. Ne pas utiliser ce mode derrière un proxy public et définir explicitement `NODE_ENV=production` dans les déploiements.

## Validation et gestion des erreurs

- Les schémas Zod sont stricts ; les clés inconnues sont refusées. Les UUID, versions, noms, types, cardinalités et comportements de suppression sont validés.
- Les valeurs JSON, ENUM, le nombre de champs et le nombre de relations ont des limites explicites.
- Les paramètres SQL sont transmis via TypeORM et QueryBuilder. Les erreurs métier renvoient un code stable ; les erreurs 5xx sont journalisées et le filtre global renvoie `Internal server error` sans stack SQL au client.
- La taille totale du corps HTTP n’est pas configurée dans `createApplication`; elle dépend du parser Express installé par Nest. Les limites par propriété ne remplacent pas une politique explicite de taille et de débit si l’API devient publique.
- Aucune limitation de débit, permission par objet/champ, journal d’audit métier ou authentification n’est fournie par ce package.

## Harnais PostgreSQL

Le helper de tests vérifie maintenant le protocole, l’hôte loopback, le nom exact de la base correspondant à l’opération et l’absence de paramètres d’URL capables de remplacer la cible (`host`, `hostaddr`, `service`, `servicefile`). Ceci est nécessaire car le parseur `pg-connection-string` accepte notamment un `host` de query string en priorité sur l’hôte de l’URL. Les tests et le benchmark utilisent des bases locales séparées. Le cleanup d’intégration n’exécute ses suppressions qu’après l’ouverture réussie de la connexion et l’affectation du workspace UUID dédié.

## Statut

Aucun contournement d’isolation workspace via les méthodes testées n’a été confirmé. Les UUID d’un autre workspace sont invisibles pour les lectures scoped, les écritures enfant échouent et les FK composites refusent les liens croisés même par SQL direct. Les risques de déploiement restent l’absence de provider d’identité et l’usage accidentel du mode de développement derrière un proxy ; ils sont bloquants avant exposition publique, pas des autorisations actuellement accordées par le garde de production.
