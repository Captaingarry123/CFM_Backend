const { S3Client, ListBucketsCommand, HeadBucketCommand, PutObjectCommand } = require('@aws-sdk/client-s3');
require('dotenv').config();

/**
 * Verify AWS S3 connection and display status on startup.
 */
const verifyS3Connection = async () => {
  console.log('\n🔍 Testing AWS S3 Connection...');
  console.log('─'.repeat(60));

  // Check if environment variables are set
  const requiredEnvVars = {
    'AWS_ACCESS_KEY_ID': process.env.AWS_ACCESS_KEY_ID,
    'AWS_SECRET_ACCESS_KEY': process.env.AWS_SECRET_ACCESS_KEY,
    'AWS_REGION': process.env.AWS_REGION,
    'AWS_BUCKET_NAME': process.env.AWS_BUCKET_NAME,
  };

  console.log('\n📋 Environment Variables Check:');
  let allEnvVarsPresent = true;
  
  Object.entries(requiredEnvVars).forEach(([key, value]) => {
    if (value) {
      // Mask sensitive values
      const displayValue = key.includes('SECRET') || key.includes('KEY') 
        ? '*'.repeat(Math.min(value.length, 20)) + '...' 
        : value;
      console.log(`   ✅ ${key.padEnd(25)} = ${displayValue}`);
    } else {
      console.log(`   ❌ ${key.padEnd(25)} = NOT SET`);
      allEnvVarsPresent = false;
    }
  });

  if (!allEnvVarsPresent) {
    console.log('\n❌ Missing required environment variables!');
    console.log('   Please check your .env file and ensure all AWS variables are set.');
    console.log('─'.repeat(60));
    return false;
  }

  try {
    // Initialize S3 client
    const s3Client = new S3Client({
      region: process.env.AWS_REGION || 'eu-north-1',
      credentials: {
        accessKeyId: process.env.AWS_ACCESS_KEY_ID,
        secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
      },
    });

    console.log('\n🔌 Attempting to connect to AWS S3...');

    const bucketName = process.env.AWS_BUCKET_NAME;
    let credentialsValidated = false;
    
    // PRIMARY TEST: Check if target bucket exists and is accessible (validates credentials)
    // This does NOT require s3:ListAllMyBuckets permission
    if (bucketName) {
      try {
        const headCommand = new HeadBucketCommand({ Bucket: bucketName });
        await s3Client.send(headCommand);
        
        console.log(`   ✅ Credentials validated successfully`);
        console.log(`   ✅ Bucket "${bucketName}" exists and is accessible`);
        credentialsValidated = true;
      } catch (error) {
        const httpStatus = error.$metadata?.httpStatusCode;
        const errorCode = error.Code || error.name;
        const errorMessage = error.message || '';
        
        // Check for credential-related errors first
        if (errorCode === 'InvalidAccessKeyId' || errorMessage.includes('InvalidAccessKeyId')) {
          console.log(`   ❌ Invalid Access Key ID - credentials may be expired or incorrect`);
          throw error;
        } else if (errorCode === 'SignatureDoesNotMatch' || errorMessage.includes('Signature')) {
          console.log(`   ❌ Invalid Secret Access Key - credentials may be expired or incorrect`);
          throw error;
        } else if (errorCode === 'NotFound' || httpStatus === 404) {
          console.log(`   ⚠️  Bucket "${bucketName}" not found`);
          console.log(`   💡 Please create the bucket or check the bucket name`);
          throw error;
        } else if (errorCode === 'Forbidden' || httpStatus === 403 || errorMessage.includes('AccessDenied') || errorMessage.includes('explicit deny')) {
          console.log(`   ❌ Access denied to bucket "${bucketName}"`);
          throw error;
        } else {
          console.log(`   ❌ Error accessing bucket: ${errorMessage}`);
          console.log(`   Error Code: ${errorCode || 'Unknown'}`);
          throw error;
        }
      }
    } else {
      // If no bucket name provided, try to list buckets as fallback
      try {
        const listCommand = new ListBucketsCommand({});
        const response = await s3Client.send(listCommand);
        console.log(`   ✅ Credentials validated successfully`);
        console.log(`   📦 Accessible buckets: ${response.Buckets?.length || 0}`);
        credentialsValidated = true;
      } catch (error) {
        console.log(`   ❌ Credential validation failed: ${error.message}`);
        throw error;
      }
    }

    // OPTIONAL TEST: Try to list buckets (only if permission allows)
    // This is just for informational purposes, not required for connection
    if (credentialsValidated && bucketName) {
      try {
        const listCommand = new ListBucketsCommand({});
        const response = await s3Client.send(listCommand);
        console.log(`   ✅ Can list buckets: ${response.Buckets?.length || 0} accessible`);
        if (response.Buckets && response.Buckets.length > 0) {
          console.log(`   📋 Bucket names:`);
          response.Buckets.forEach((bucket, index) => {
            const marker = bucket.Name === bucketName ? ' ⭐ (Target)' : '';
            console.log(`      ${index + 1}. ${bucket.Name}${marker}`);
          });
        }
      } catch (listError) {
        // This is OK - user might not have ListAllMyBuckets permission
        if (listError.name === 'AccessDenied' || listError.message.includes('ListAllMyBuckets')) {
          console.log(`   ⚠️  Cannot list all buckets (missing s3:ListAllMyBuckets permission)`);
          console.log(`   ℹ️  This is OK - bucket access works without this permission`);
        } else {
          console.log(`   ⚠️  Cannot list buckets: ${listError.message}`);
          console.log(`   ℹ️  This is OK - bucket access is working`);
        }
        // Don't throw - this is optional
      }
    }

    // Display connection summary
    console.log('\n📊 Connection Summary:');
    console.log('─'.repeat(60));
    console.log(`   ✅ AWS Region:        ${process.env.AWS_REGION}`);
    console.log(`   ✅ Bucket Name:       ${process.env.AWS_BUCKET_NAME}`);
    console.log(`   ✅ Access Key ID:     ${process.env.AWS_ACCESS_KEY_ID.substring(0, 8)}...`);
    console.log(`   ✅ Connection:       SUCCESS`);
    console.log('─'.repeat(60));
    console.log('✅ AWS S3 connection established successfully!\n');

    return true;
  } catch (error) {
    console.log('\n❌ AWS S3 Connection Failed!');
    console.log('─'.repeat(60));
    
    const httpStatus = error.$metadata?.httpStatusCode;
    const errorCode = error.Code || error.name || 'Unknown';
    const errorMessage = error.message || 'Unknown error';
    
    console.log(`   Error Type:    ${errorCode}`);
    console.log(`   Error Message: ${errorMessage}`);
    
    if (error.$metadata) {
      console.log(`   HTTP Status:   ${httpStatus || 'N/A'}`);
      console.log(`   Request ID:    ${error.$metadata.requestId || 'N/A'}`);
    }

    // Check for expired/invalid credentials
    if (errorCode === 'InvalidAccessKeyId' || errorMessage.includes('InvalidAccessKeyId')) {
      console.log('\n🔑 Credential Issue Detected:');
      console.log('   ❌ Access Key ID is invalid or expired');
      console.log('   💡 Please check your AWS_ACCESS_KEY_ID in .env file');
      console.log('   💡 Generate new access keys from AWS IAM console if needed');
    } else if (errorCode === 'SignatureDoesNotMatch' || errorMessage.includes('Signature')) {
      console.log('\n🔑 Credential Issue Detected:');
      console.log('   ❌ Secret Access Key is invalid or expired');
      console.log('   💡 Please check your AWS_SECRET_ACCESS_KEY in .env file');
      console.log('   💡 Generate new access keys from AWS IAM console if needed');
    } else if (errorCode === 'Forbidden' || httpStatus === 403 || errorMessage.includes('AccessDenied') || errorMessage.includes('explicit deny')) {
      
      // CRITICAL: Check for AWS Compromised Key Quarantine
      const isQuarantineIssue = errorMessage.includes('explicit deny') || 
                                errorMessage.includes('Quarantine') ||
                                errorMessage.includes('compromised');
      
      if (isQuarantineIssue) {
        console.log('\n🚨 CRITICAL ISSUE DETECTED: AWS COMPROMISED KEY QUARANTINE');
        console.log('─'.repeat(60));
        console.log('   ❌ Your IAM user has "AWSCompromisedKeyQuarantineV3" policy attached');
        console.log('   ❌ This policy EXPLICITLY DENIES all actions, overriding any Allow policies');
        console.log('   ❌ This is why you see "explicit deny in an identity-based policy" error');
        console.log('\n   🔧 SOLUTION: Remove the Quarantine Policy');
        console.log('   ──────────────────────────────────────────────────────');
        console.log('   Step 1: Go to AWS Console → IAM → Users → mern-s3-user');
        console.log('   Step 2: Click on "Permissions" tab');
        console.log('   Step 3: Find "AWSCompromisedKeyQuarantineV3" in the policies list');
        console.log('   Step 4: Select the checkbox next to it');
        console.log('   Step 5: Click "Remove" button (top right)');
        console.log('   Step 6: Confirm removal');
        console.log('   Step 7: Restart your server');
        console.log('   ──────────────────────────────────────────────────────');
        console.log('\n   ⚠️  IMPORTANT NOTES:');
        console.log('   • If you cannot remove this policy, AWS has quarantined your user');
        console.log('   • In that case, you MUST create a NEW IAM user with proper permissions');
        console.log('   • The quarantined user cannot be used even with new access keys');
        console.log('   • New user steps: IAM → Users → Add users → Create with S3 permissions');
        console.log('   ──────────────────────────────────────────────────────');
      } else {
        console.log('\n🔐 Permission Issue Detected:');
        console.log('   ❌ IAM user "mern-s3-user" does not have required S3 permissions');
        console.log('\n   📋 EXACT IAM POLICY NEEDED:');
        console.log('   ──────────────────────────────────────────────────────');
        console.log('   Go to: AWS Console → IAM → Users → mern-s3-user');
        console.log('   → Click "Add permissions" → "Create inline policy"');
        console.log('   → Switch to "JSON" tab');
        console.log('   → Paste this policy:');
        console.log('   ──────────────────────────────────────────────────────');
        console.log(JSON.stringify({
          Version: "2012-10-17",
          Statement: [
            {
              Effect: "Allow",
              Action: [
                "s3:HeadBucket",
                "s3:PutObject",
                "s3:GetObject",
                "s3:DeleteObject"
              ],
              Resource: [
                `arn:aws:s3:::${process.env.AWS_BUCKET_NAME}`,
                `arn:aws:s3:::${process.env.AWS_BUCKET_NAME}/*`
              ]
            }
          ]
        }, null, 2));
        console.log('   ──────────────────────────────────────────────────────');
        console.log('   → Name: "S3BucketAccessPolicy"');
        console.log('   → Click "Create policy"');
        console.log('   → Restart your server');
        console.log('   ──────────────────────────────────────────────────────');
      }
    }

    console.log('\n💡 Troubleshooting Tips:');
    console.log('   1. Verify AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY are correct');
    console.log('   2. Check if your IAM user has S3 permissions for the bucket');
    console.log('   3. Verify AWS_REGION matches your bucket region');
    console.log('   4. Ensure AWS_BUCKET_NAME is correct');
    console.log('   5. Check your AWS account status and billing');
    console.log('   6. Verify IAM user has s3:HeadBucket permission for the bucket');
    console.log('─'.repeat(60));
    console.log('⚠️  Server will continue, but S3 uploads will fail until connection is fixed.\n');

    return false;
  }
};

module.exports = { verifyS3Connection };