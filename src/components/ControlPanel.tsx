'use client'

import { useState, useEffect } from 'react'
import { type Address, type Hex, isAddress, isHex } from 'viem'
import { useConnection, useConnect, useConnectors, useDisconnect, useSwitchChain, useSignTypedData, useEnsAddress } from 'wagmi'
import { baseSepolia, mainnet } from 'wagmi/chains'
import type { FlowStep, AssociatedAccountRecord, SignedAssociationRecord } from '@/lib/types'
import { KEY_TYPES, addressToErc7930 } from '@/lib/types'
import { EIP712_DOMAIN, ASSOCIATED_ACCOUNT_RECORD_TYPES } from '@/lib/eip712'

interface ControlPanelProps {
  flowStep: FlowStep
  setFlowStep: (step: FlowStep) => void
  aar: AssociatedAccountRecord
  setAar: (aar: AssociatedAccountRecord) => void
  sar: SignedAssociationRecord
  setSar: (sar: SignedAssociationRecord) => void
}

export function ControlPanel({ 
  flowStep, 
  setFlowStep, 
  aar, 
  setAar, 
  sar, 
  setSar 
}: ControlPanelProps) {
  const connection = useConnection()
  const { connect } = useConnect()
  const connectors = useConnectors()
  const { disconnect } = useDisconnect()
  const { switchChain } = useSwitchChain()
  const { signTypedDataAsync } = useSignTypedData()

  // Derive connection state
  const isConnected = connection.status === 'connected'
  const address = connection.addresses?.[0]
  const chainId = connection.chainId
  const chainName = connection.chain?.name

  const [approverInput, setApproverInput] = useState('')
  const [initiatorAddress, setInitiatorAddress] = useState<Address | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [isProcessing, setIsProcessing] = useState(false)
  const [awaitingInitiatorConnect, setAwaitingInitiatorConnect] = useState(true)
  const [awaitingApproverConnect, setAwaitingApproverConnect] = useState(false)
  
  // Optional AAR fields
  const [showAdvanced, setShowAdvanced] = useState(false)
  const [validUntilInput, setValidUntilInput] = useState('')
  const [interfaceIdInput, setInterfaceIdInput] = useState('')
  const [dataInput, setDataInput] = useState('')

  // ENS resolution - check if input looks like an ENS name
  const isEnsName = approverInput.includes('.') && !approverInput.startsWith('0x')
  const { data: resolvedAddress, isLoading: isResolvingEns } = useEnsAddress({
    name: isEnsName ? approverInput : undefined,
    chainId: mainnet.id,
  })

  // The effective approver address (resolved ENS or raw input)
  const effectiveApproverAddress: Address | null = resolvedAddress ?? (isAddress(approverInput) ? approverInput as Address : null)

  // Check if approver matches initiator
  const isSameAsInitiator = !!(initiatorAddress && effectiveApproverAddress && 
    effectiveApproverAddress.toLowerCase() === initiatorAddress.toLowerCase())

  // Check if on wrong chain
  const isWrongChain = isConnected && chainId !== baseSepolia.id

  const handleSwitchNetwork = () => {
    switchChain({ chainId: baseSepolia.id })
  }

  // Track when wallet disconnects so we can detect new connections
  useEffect(() => {
    if (!isConnected) {
      if (flowStep === 'connect-initiator') {
        setAwaitingInitiatorConnect(true)
      }
      if (flowStep === 'connect-approver') {
        setAwaitingApproverConnect(true)
      }
    }
  }, [flowStep, isConnected])

  // Handle initiator connection - only advance after fresh connection
  useEffect(() => {
    if (flowStep === 'connect-initiator' && isConnected && address && awaitingInitiatorConnect) {
      setInitiatorAddress(address)
      setAwaitingInitiatorConnect(false)
      // Populate initiator in AAR immediately
      setAar({
        ...aar,
        initiator: addressToErc7930(address, baseSepolia.id),
      })
      setFlowStep('input-approver')
    }
  }, [flowStep, isConnected, address, awaitingInitiatorConnect, setFlowStep, setAar, aar])

  // Handle approver connection - only validate after we see a NEW connection
  useEffect(() => {
    if (flowStep === 'connect-approver' && isConnected && address && awaitingApproverConnect && effectiveApproverAddress) {
      if (address.toLowerCase() !== effectiveApproverAddress.toLowerCase()) {
        setError('Wrong wallet. Connect the approver address.')
      } else {
        setError(null)
        setFlowStep('sign-approver')
      }
      setAwaitingApproverConnect(false)
    }
  }, [flowStep, isConnected, address, effectiveApproverAddress, awaitingApproverConnect, setFlowStep])

  const handleConnectWallet = () => {
    const injected = connectors.find(c => c.id === 'injected') || connectors[0]
    if (injected) {
      connect({ connector: injected })
    }
  }

  const handleSubmitApprover = () => {
    if (!initiatorAddress) {
      setError('Initiator address not set')
      return
    }
    if (!effectiveApproverAddress) {
      setError(isEnsName ? 'ENS name not found' : 'Invalid address')
      return
    }
    if (effectiveApproverAddress.toLowerCase() === initiatorAddress.toLowerCase()) {
      setError('Must be different from initiator')
      return
    }
    
    // Validate optional fields
    let validUntil = 0n
    if (validUntilInput) {
      const timestamp = parseInt(validUntilInput, 10)
      if (isNaN(timestamp) || timestamp < 0) {
        setError('Invalid validUntil timestamp')
        return
      }
      validUntil = BigInt(timestamp)
    }
    
    let interfaceId: Hex = '0x00000000'
    if (interfaceIdInput) {
      if (!isHex(interfaceIdInput) || interfaceIdInput.length !== 10) {
        setError('Interface ID must be 4 bytes (e.g., 0x12345678)')
        return
      }
      interfaceId = interfaceIdInput as Hex
    }
    
    let data: Hex = '0x'
    if (dataInput) {
      if (!isHex(dataInput)) {
        setError('Data must be valid hex (e.g., 0x1234)')
        return
      }
      data = dataInput as Hex
    }
    
    setError(null)
    
    // Create the AAR
    const now = BigInt(Math.floor(Date.now() / 1000))
    const newAar: AssociatedAccountRecord = {
      initiator: addressToErc7930(initiatorAddress, baseSepolia.id),
      approver: addressToErc7930(effectiveApproverAddress, baseSepolia.id),
      validAt: now,
      validUntil,
      interfaceId,
      data,
    }
    setAar(newAar)
    setSar({
      ...sar,
      record: newAar,
    })
    setFlowStep('sign-initiator')
  }

  const handleSignInitiator = async () => {
    setIsProcessing(true)
    setError(null)
    try {
      const signature = await signTypedDataAsync({
        domain: EIP712_DOMAIN,
        types: ASSOCIATED_ACCOUNT_RECORD_TYPES,
        primaryType: 'AssociatedAccountRecord',
        message: {
          initiator: aar.initiator,
          approver: aar.approver,
          validAt: Number(aar.validAt),
          validUntil: Number(aar.validUntil),
          interfaceId: aar.interfaceId,
          data: aar.data,
        },
      })
      setSar({
        ...sar,
        initiatorSignature: signature,
        initiatorKeyType: KEY_TYPES.K1,
      })
      // Disconnect so user can connect approver wallet
      disconnect()
      setFlowStep('connect-approver')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Signing failed')
    } finally {
      setIsProcessing(false)
    }
  }

  const handleSignApprover = async () => {
    setIsProcessing(true)
    setError(null)
    try {
      const signature = await signTypedDataAsync({
        domain: EIP712_DOMAIN,
        types: ASSOCIATED_ACCOUNT_RECORD_TYPES,
        primaryType: 'AssociatedAccountRecord',
        message: {
          initiator: aar.initiator,
          approver: aar.approver,
          validAt: Number(aar.validAt),
          validUntil: Number(aar.validUntil),
          interfaceId: aar.interfaceId,
          data: aar.data,
        },
      })
      setSar({
        ...sar,
        approverSignature: signature,
        approverKeyType: KEY_TYPES.K1,
      })
      setFlowStep('store-association')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Signing failed')
    } finally {
      setIsProcessing(false)
    }
  }

  const handleStoreAssociation = () => {
    // In a real app, this would call the AssociationsStore contract
    // For demo purposes, we just mark as complete
    setFlowStep('complete')
  }

  const handleRevoke = () => {
    const now = BigInt(Math.floor(Date.now() / 1000))
    setSar({
      ...sar,
      revokedAt: now,
    })
  }

  const handleReset = () => {
    disconnect()
    setFlowStep('connect-initiator')
    setApproverInput('')
    setInitiatorAddress(null)
    setError(null)
    // Reset optional fields
    setShowAdvanced(false)
    setValidUntilInput('')
    setInterfaceIdInput('')
    setDataInput('')
    // Set to false - the disconnect tracking useEffect will set to true after disconnect completes
    setAwaitingInitiatorConnect(false)
    setAwaitingApproverConnect(false)
    setAar({
      initiator: '0x',
      approver: '0x',
      validAt: 0n,
      validUntil: 0n,
      interfaceId: '0x00000000',
      data: '0x',
    })
    setSar({
      revokedAt: 0n,
      initiatorKeyType: 0,
      approverKeyType: 0,
      initiatorSignature: '0x',
      approverSignature: '0x',
      record: {
        initiator: '0x',
        approver: '0x',
        validAt: 0n,
        validUntil: 0n,
        interfaceId: '0x00000000',
        data: '0x',
      },
    })
  }

  return (
    <div className="control-panel">
      <h2>Controls</h2>
      
      {/* Connection Status */}
      <div className="status-section">
        <div className="status-item">
          <span className="label">Status:</span>
          <span className={`value ${isConnected ? 'connected' : 'disconnected'}`}>
            {isConnected ? 'Connected' : 'Disconnected'}
          </span>
        </div>
        {isConnected && (
          <>
            <div className="status-item">
              <span className="label">Address:</span>
              <span className="value address">{address?.slice(0, 6)}...{address?.slice(-4)}</span>
            </div>
            <div className="status-item">
              <span className="label">Chain:</span>
              <span className={`value ${chainId === baseSepolia.id ? 'correct-chain' : 'wrong-chain'}`}>
                {chainId === baseSepolia.id ? 'Base Sepolia' : (chainName || `Chain ${chainId}`)}
              </span>
            </div>
            <div className="wallet-actions">
              {isWrongChain && (
                <button onClick={handleSwitchNetwork} className="switch-network-btn">
                  Switch to Base Sepolia
                </button>
              )}
              <button onClick={() => disconnect()} className="disconnect-btn">
                Disconnect
              </button>
            </div>
          </>
        )}
      </div>

      {/* Flow Steps */}
      <div className="flow-section">
        <h3>Step {getStepNumber(flowStep)} of 7</h3>
        
        {flowStep === 'connect-initiator' && (
          <div className="step-content">
            <p>Connect your Initiator wallet</p>
            <button onClick={handleConnectWallet} className="primary-btn">
              Connect Wallet
            </button>
          </div>
        )}

        {flowStep === 'input-approver' && (
          <div className="step-content">
            <p>Enter the address or ENS name of your second wallet (Approver)</p>
            <input
              type="text"
              value={approverInput}
              onChange={(e) => setApproverInput(e.target.value)}
              placeholder="0x... or vitalik.eth"
              className="address-input"
            />
            {isEnsName && (
              <div className="ens-status">
                {isResolvingEns ? (
                  <span className="resolving">Resolving ENS...</span>
                ) : resolvedAddress ? (
                  <span className="resolved">
                    → {resolvedAddress.slice(0, 6)}...{resolvedAddress.slice(-4)}
                  </span>
                ) : approverInput.length > 3 ? (
                  <span className="not-found">ENS name not found</span>
                ) : null}
              </div>
            )}
            {isSameAsInitiator && (
              <div className="same-address-error">
                Approver must be different from initiator address
              </div>
            )}
            
            {/* Advanced Options Toggle */}
            <button 
              type="button"
              onClick={() => setShowAdvanced(!showAdvanced)}
              className="advanced-toggle"
            >
              {showAdvanced ? '▼' : '▶'} Advanced Options
            </button>
            
            {showAdvanced && (
              <div className="advanced-options">
                <div className="optional-field">
                  <label className="optional-label">
                    Valid Until <span className="optional-hint">(Unix timestamp, 0 = no expiry)</span>
                  </label>
                  <input
                    type="text"
                    value={validUntilInput}
                    onChange={(e) => setValidUntilInput(e.target.value)}
                    placeholder="0"
                    className="optional-input"
                  />
                </div>
                <div className="optional-field">
                  <label className="optional-label">
                    Interface ID <span className="optional-hint">(bytes4)</span>
                  </label>
                  <input
                    type="text"
                    value={interfaceIdInput}
                    onChange={(e) => setInterfaceIdInput(e.target.value)}
                    placeholder="0x00000000"
                    className="optional-input"
                  />
                </div>
                <div className="optional-field">
                  <label className="optional-label">
                    Data <span className="optional-hint">(hex bytes)</span>
                  </label>
                  <input
                    type="text"
                    value={dataInput}
                    onChange={(e) => setDataInput(e.target.value)}
                    placeholder="0x"
                    className="optional-input"
                  />
                </div>
              </div>
            )}
            
            <button 
              onClick={handleSubmitApprover} 
              className="primary-btn"
              disabled={isResolvingEns || isSameAsInitiator}
            >
              {isResolvingEns ? 'Resolving...' : 'Continue'}
            </button>
          </div>
        )}

        {flowStep === 'sign-initiator' && (
          <div className="step-content">
            <p>Sign the association with your initiator wallet</p>
            <button 
              onClick={handleSignInitiator} 
              className="primary-btn"
              disabled={isProcessing}
            >
              {isProcessing ? 'Signing...' : 'Sign Association'}
            </button>
          </div>
        )}

        {flowStep === 'connect-approver' && (
          <div className="step-content">
            <p>Switch to your second wallet using your wallet extension</p>
            <div className="expected-address">
              <span className="expected-label">Expected address:</span>
              <span className="expected-value">
                {effectiveApproverAddress?.slice(0, 6)}...{effectiveApproverAddress?.slice(-4)}
              </span>
              {isEnsName && <span className="ens-hint">({approverInput})</span>}
            </div>
            <p className="hint">Waiting for wallet change...</p>
          </div>
        )}

        {flowStep === 'sign-approver' && (
          <div className="step-content">
            <p>Sign the association with your approver wallet</p>
            <button 
              onClick={handleSignApprover} 
              className="primary-btn"
              disabled={isProcessing}
            >
              {isProcessing ? 'Signing...' : 'Sign Association'}
            </button>
          </div>
        )}

        {flowStep === 'store-association' && (
          <div className="step-content">
            <p>Store the association onchain</p>
            <button onClick={handleStoreAssociation} className="primary-btn">
              Store Association
            </button>
          </div>
        )}

        {flowStep === 'complete' && (
          <div className="step-content">
            <p className="success">✓ Association complete!</p>
            {sar.revokedAt === 0n ? (
              <button onClick={handleRevoke} className="danger-btn">
                Revoke Association
              </button>
            ) : (
              <p className="revoked">Association has been revoked</p>
            )}
          </div>
        )}
      </div>

      {/* Error Display */}
      {error && (
        <div className="error-message">
          {error}
        </div>
      )}

      {/* Reset Button */}
      {flowStep !== 'connect-initiator' && (
        <button onClick={handleReset} className="reset-btn">
          Start Over
        </button>
      )}
    </div>
  )
}

function getStepNumber(step: FlowStep): number {
  const steps: FlowStep[] = [
    'connect-initiator',
    'input-approver', 
    'sign-initiator',
    'connect-approver',
    'sign-approver',
    'store-association',
    'complete'
  ]
  return steps.indexOf(step) + 1
}

