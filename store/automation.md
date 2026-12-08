# Publishing by tag

Pushing a tag like `v0.3.1` runs the tests, builds the zip, creates a GitHub release with it and submits it to the Chrome Web Store for review. Without the variable `CWS_EXTENSION_ID`, only the GitHub release is made. The store publishes it by itself after approval, with the visibility set in the dashboard.

## Release

```sh
npm version patch       # or minor, major, or an exact number
git push --follow-tags
```

`npm version` changes the version in `package.json` and both manifests, commits and creates the tag. The workflow stops if they do not match.

The store refuses a version that is not higher than the last one. Changes to texts, images or the Privacy tab are still made in the dashboard, and so are reasons for new permissions.

## Set up, once

The API cannot create an extension. Upload the first version in the dashboard and fill in the Store listing and Privacy tabs before this.

1. Open [Google Cloud Shell](https://shell.cloud.google.com) with the account you want to own the project, and run the commands below. Project IDs are unique worldwide, so pick another one if it is taken.

   ```sh
   PROJECT=peeriscope-publish
   gcloud projects create $PROJECT
   gcloud config set project $PROJECT
   gcloud services enable chromewebstore.googleapis.com iamcredentials.googleapis.com sts.googleapis.com iam.googleapis.com
   gcloud iam service-accounts create store-publisher
   gcloud iam workload-identity-pools create github --location=global
   # 1487928800 is the ID of this repository. Unlike its name, nobody can take it over.
   gcloud iam workload-identity-pools providers create-oidc peeriscope --location=global --workload-identity-pool=github \
     --issuer-uri=https://token.actions.githubusercontent.com \
     --attribute-mapping=google.subject=assertion.sub,attribute.repository_id=assertion.repository_id \
     --attribute-condition="assertion.repository_id == '1487928800' && (assertion.ref == 'refs/heads/main' || assertion.ref.startsWith('refs/tags/v'))"
   NUMBER=$(gcloud projects describe $PROJECT --format='value(projectNumber)')
   gcloud iam service-accounts add-iam-policy-binding store-publisher@$PROJECT.iam.gserviceaccount.com --role=roles/iam.workloadIdentityUser \
     --member="principalSet://iam.googleapis.com/projects/$NUMBER/locations/global/workloadIdentityPools/github/attribute.repository_id/1487928800"
   echo "GCP_PROVIDER=projects/$NUMBER/locations/global/workloadIdentityPools/github/providers/peeriscope"
   echo "GCP_SERVICE_ACCOUNT=store-publisher@$PROJECT.iam.gserviceaccount.com"
   ```

2. In the [developer dashboard](https://chrome.google.com/webstore/devconsole), open Account and add the service account's email.
3. Save four repository variables. None of them is a secret.

   ```sh
   gh variable set GCP_PROVIDER --body "…"
   gh variable set GCP_SERVICE_ACCOUNT --body "…"
   gh variable set CWS_PUBLISHER_ID --body "…"  # in the address of the dashboard
   gh variable set CWS_EXTENSION_ID --body "…"  # 32 letters, shown after the first upload
   ```

4. Check the access with `gh workflow run publish.yml`. Started by hand, it only reads the status of the extension and publishes nothing.
